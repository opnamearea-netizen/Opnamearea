export type ImeiImportItem = { imei: string; brand: string | null; device_type: string | null };
export type NonImeiImportItem = { material: string; description: string | null; expected_quantity: number };

const normalizeHeader = (value: unknown) => String(value ?? "").replace(/^\uFEFF/, "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
export const normalizeImei = (value: unknown) =>
  String(value ?? "").trim().replace(/[\s-]/g, "").replace(/^'+/, "").toUpperCase();

export const imeiMatchKey = (value: unknown) => {
  const imei = normalizeImei(value);
  return /^[0-9]+$/.test(imei) ? imei.replace(/^0+(?=\d)/, "") : imei;
};

export function parseDelimitedText(text: string): string[][] {
  const source = text.replace(/^\uFEFF/, "");
  const delimiterCounts = new Map<string, number>([[",", 0], [";", 0], ["\t", 0]]);
  let quoted = false;
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (character === '"') {
      if (quoted && source[index + 1] === '"') index++;
      else quoted = !quoted;
    } else if (!quoted && delimiterCounts.has(character)) {
      delimiterCounts.set(character, (delimiterCounts.get(character) ?? 0) + 1);
    }
  }
  const delimiter = [...delimiterCounts].sort((left, right) => right[1] - left[1])[0];
  const separator = delimiter && delimiter[1] > 0 ? delimiter[0] : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  quoted = false;
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (character === '"') {
      if (quoted && source[index + 1] === '"') {
        value += '"';
        index++;
      } else {
        quoted = !quoted;
      }
    } else if (character === separator && !quoted) {
      row.push(value);
      value = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && source[index + 1] === "\n") index++;
      row.push(value);
      value = "";
      if (row.some(cell => cell.trim())) rows.push(row);
      row = [];
    } else {
      value += character;
    }
  }
  if (quoted) throw new Error("CSV memiliki tanda kutip yang tidak berpasangan.");
  row.push(value);
  if (row.some(cell => cell.trim())) rows.push(row);
  return rows;
}

function findHeaderRow(
  rows: unknown[][],
  isHeader: (headers: string[]) => boolean
): { index: number; headers: string[] } | undefined {
  for (let index = 0; index < rows.length; index++) {
    const headers = rows[index].map(normalizeHeader);
    if (isHeader(headers)) return { index, headers };
  }
  return undefined;
}

const isImeiHeader = (headers: string[]) =>
  ["manufserialnumber", "snfisik", "serialnumber"].some(header => headers.includes(header))
  || headers.some(header => header === "imei" || header.includes("serial") || header === "sn");
const isNonImeiHeader = (headers: string[]) =>
  headers.includes("material") && headers.includes("actualinventory");

export const hasImeiMasterHeaders = (rows: unknown[][]) =>
  findHeaderRow(rows, isImeiHeader) !== undefined;
export const hasNonImeiMasterHeaders = (rows: unknown[][]) =>
  findHeaderRow(rows, isNonImeiHeader) !== undefined;

export function parseImeiMaster(rows: unknown[][]) {
  const headerRow = findHeaderRow(rows, isImeiHeader);
  if (!headerRow) throw new Error("Header kolom IMEI/serial tidak ditemukan. Pastikan sheet memuat ManufSerialNumber, SN Fisik, Serial Number, atau IMEI.");
  const { headers } = headerRow;
  const referenceIndexes = ["manufserialnumber", "snfisik", "serialnumber"]
    .map(header => headers.indexOf(header))
    .filter(index => index >= 0);
  const fallbackIndex = headers.findIndex(header => header === "imei" || header.includes("serial") || header === "sn");
  if (!referenceIndexes.length && fallbackIndex < 0) {
    throw new Error("Kolom ManufSerialNumber, SN Fisik, Serial Number, atau IMEI tidak ditemukan.");
  }
  const serialIndexes = referenceIndexes.length ? referenceIndexes : [fallbackIndex];
  const brandIndex = ["brandname", "brand", "merek"].map(header => headers.indexOf(header)).find(index => index >= 0) ?? -1;
  const typeIndex = ["articledescription", "article", "tipe", "type", "model"]
    .map(header => headers.indexOf(header)).find(index => index >= 0) ?? -1;
  const items = new Map<string, ImeiImportItem>();
  let rowsWithoutSerial = 0;
  let duplicateRows = 0;
  let rowsRead = 0;

  for (const row of rows.slice(headerRow.index + 1)) {
    if (!row.some(value => String(value ?? "").trim())) continue;
    rowsRead++;
    const rawSerial = serialIndexes.map(index => row[index]).find(value => String(value ?? "").trim() !== "");
    if (rawSerial === undefined) {
      rowsWithoutSerial++;
      continue;
    }
    if (typeof rawSerial === "number" && !Number.isSafeInteger(rawSerial)) {
      throw new Error("Ada serial/IMEI Excel yang tersimpan sebagai angka dengan presisi hilang. Format kolom serial sebagai teks lalu unggah ulang.");
    }
    const imei = normalizeImei(rawSerial);
    if (!/^[0-9A-Z\/.*_]{8,40}$/.test(imei)) {
      throw new Error(`Nilai serial/IMEI tidak valid: ${imei}. Periksa format data pada sheet master data IMEI.`);
    }
    if (items.has(imei)) duplicateRows++;
    items.set(imei, {
      imei,
      brand: brandIndex >= 0 ? String(row[brandIndex] ?? "").trim() || null : null,
      device_type: typeIndex >= 0 ? String(row[typeIndex] ?? "").trim() || null : null
    });
  }
  return { items: [...items.values()], rowsWithoutSerial, duplicateRows, rowsRead };
}

export function parseNonImeiMaster(rows: unknown[][]): NonImeiImportItem[] {
  const headerRow = findHeaderRow(rows, isNonImeiHeader);
  if (!headerRow) throw new Error("Header Material dan Actual Inventory tidak ditemukan pada sheet non-IMEI.");
  const { headers } = headerRow;
  const materialIndex = headers.indexOf("material");
  const descriptionIndex = headers.indexOf("materialdescription");
  const quantityIndex = headers.indexOf("actualinventory");

  const items = new Map<string, NonImeiImportItem>();
  for (const row of rows.slice(headerRow.index + 1)) {
    const material = String(row[materialIndex] ?? "").trim();
    if (!material) continue;
    const rawQuantity = row[quantityIndex];
    const expectedQuantity = rawQuantity === null || rawQuantity === undefined || String(rawQuantity).trim() === ""
      ? 0
      : typeof rawQuantity === "number" ? rawQuantity : Number(String(rawQuantity).trim());
    if (!Number.isFinite(expectedQuantity) || expectedQuantity < 0) {
      throw new Error(`Actual Inventory untuk material ${material} harus berupa angka nol atau lebih.`);
    }
    const existing = items.get(material);
    items.set(material, {
      material,
      description: (existing?.description || (descriptionIndex >= 0 ? String(row[descriptionIndex] ?? "").trim() : "")) || null,
      expected_quantity: (existing?.expected_quantity || 0) + expectedQuantity
    });
  }
  return [...items.values()];
}
