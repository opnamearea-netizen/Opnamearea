export type ImeiImportItem = { imei: string; brand: string | null; device_type: string | null };
export type NonImeiImportItem = { material: string; description: string | null; expected_quantity: number };

const normalizeHeader = (value: unknown) => String(value ?? "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
export const normalizeImei = (value: unknown) =>
  String(value ?? "").trim().replace(/[\s-]/g, "").replace(/^'+/, "").toUpperCase();

export const imeiMatchKey = (value: unknown) => {
  const imei = normalizeImei(value);
  return /^[0-9]+$/.test(imei) ? imei.replace(/^0+(?=\d)/, "") : imei;
};

export function parseImeiMaster(rows: unknown[][]) {
  if (!rows.length) throw new Error("Sheet master data IMEI tidak memiliki header.");
  const headers = rows[0].map(normalizeHeader);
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

  for (const row of rows.slice(1)) {
    if (!row.some(value => String(value ?? "").trim())) continue;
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
    items.set(imei, {
      imei,
      brand: brandIndex >= 0 ? String(row[brandIndex] ?? "").trim() || null : null,
      device_type: typeIndex >= 0 ? String(row[typeIndex] ?? "").trim() || null : null
    });
  }
  return { items: [...items.values()], rowsWithoutSerial };
}

export function parseNonImeiMaster(rows: unknown[][]): NonImeiImportItem[] {
  if (!rows.length) throw new Error("Sheet master data non IMEI tidak memiliki header.");
  const headers = rows[0].map(normalizeHeader);
  const materialIndex = headers.indexOf("material");
  const descriptionIndex = headers.indexOf("materialdescription");
  const quantityIndex = headers.indexOf("actualinventory");
  if (materialIndex < 0 || quantityIndex < 0) {
    throw new Error("Sheet master data non IMEI harus memiliki kolom Material dan Actual Inventory.");
  }

  const items = new Map<string, NonImeiImportItem>();
  for (const row of rows.slice(1)) {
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
