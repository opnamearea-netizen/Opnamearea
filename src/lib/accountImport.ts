import { isAdminStoreName } from "./storeName.ts";

export type AccountTemplateStore = { id: string; name: string };
export type AccountTemplateRole = "tsh" | "store_leader" | "staff";
export type AccountTemplateRecord = {
  row_number: number;
  full_name: string;
  email: string;
  default_password: string;
  store_id: string | null;
  store_name: string | null;
  role: AccountTemplateRole;
};

const normalizeHeader = (value: unknown) => String(value ?? "").trim().toLowerCase().replace(/[^a-z0-9]/g, "");
const normalizeText = (value: unknown) => String(value ?? "").trim().toLowerCase();

export function parseAccountTemplate(rows: unknown[][], stores: AccountTemplateStore[]): AccountTemplateRecord[] {
  if (!rows.length) throw new Error("Sheet DAFTAR AKUN tidak memiliki header.");
  const headers = rows[0].map(normalizeHeader);
  const indexes = {
    name: headers.indexOf("nama"),
    email: headers.indexOf("email"),
    password: headers.indexOf("passworddefault"),
    storeCode: headers.indexOf("codestore"),
    storeName: headers.indexOf("storename"),
    role: headers.indexOf("role")
  };
  if (indexes.name < 0 || indexes.email < 0 || indexes.password < 0 || indexes.role < 0) {
    throw new Error("Kolom NAMA, EMAIL, PASSWORD DEFAULT, dan ROLE wajib tersedia.");
  }
  if (indexes.storeCode < 0 && indexes.storeName < 0) {
    throw new Error("Kolom CODE_STORE atau STORE_NAME wajib tersedia.");
  }

  const seenEmails = new Set<string>();
  const newStoreNamesByCode = new Map<string, string>();
  const accounts: AccountTemplateRecord[] = [];
  for (const [index, row] of rows.slice(1).entries()) {
    if (!row.some(value => String(value ?? "").trim())) continue;
    const rowNumber = index + 2;
    const fullName = String(row[indexes.name] ?? "").trim();
    const email = String(row[indexes.email] ?? "").trim().toLowerCase();
    const roleValue = normalizeHeader(row[indexes.role]);
    const rawPassword = row[indexes.password];
    const defaultPassword = typeof rawPassword === "number"
      ? Number.isSafeInteger(rawPassword) && rawPassword >= 0 ? String(rawPassword) : ""
      : String(rawPassword ?? "").trim();
    const role: AccountTemplateRole | null = roleValue === "tsh"
      ? "tsh"
      : roleValue === "storeleader"
        ? "store_leader"
        : ["staff", "karyawan", "employee"].includes(roleValue)
          ? "staff"
          : null;

    if (!fullName || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !role) {
      throw new Error(`Data nama, email, atau role tidak valid pada baris ${rowNumber}.`);
    }
    if (defaultPassword.length < 6 || defaultPassword.length > 72) {
      throw new Error(`Password default pada baris ${rowNumber} harus 6–72 karakter. Isi password sebagai teks atau angka bulat.`);
    }
    if (seenEmails.has(email)) throw new Error(`Email duplikat pada file di baris ${rowNumber}.`);
    seenEmails.add(email);

    let storeId: string | null = null;
    let resolvedStoreName: string | null = null;
    if (role !== "tsh") {
      const storeCode = indexes.storeCode >= 0 ? String(row[indexes.storeCode] ?? "").trim().toUpperCase() : "";
      const storeName = indexes.storeName >= 0 ? String(row[indexes.storeName] ?? "").trim() : "";
      if (storeName && isAdminStoreName(storeName)) {
        throw new Error(`"Admin" bukan nama toko yang valid pada baris ${rowNumber}.`);
      }
      let matchedStore: AccountTemplateStore | undefined;
      if (storeCode) {
        matchedStore = stores.find(store => store.id.toUpperCase() === storeCode);
        if (!matchedStore) {
          if (!storeName) {
            throw new Error(`STORE_NAME wajib diisi untuk membuat toko baru dengan CODE_STORE "${storeCode}" pada baris ${rowNumber}.`);
          }
          const priorName = newStoreNamesByCode.get(storeCode);
          if (priorName && normalizeText(priorName) !== normalizeText(storeName)) {
            throw new Error(`CODE_STORE "${storeCode}" memiliki STORE_NAME berbeda pada template (baris ${rowNumber}).`);
          }
          newStoreNamesByCode.set(storeCode, storeName);
          matchedStore = { id: storeCode, name: storeName };
        }
        if (storeName && normalizeText(matchedStore.name) !== normalizeText(storeName)) {
          throw new Error(`CODE_STORE dan STORE_NAME berbeda pada baris ${rowNumber}.`);
        }
      } else if (storeName) {
        const byName = stores.filter(store => normalizeText(store.name) === normalizeText(storeName));
        if (byName.length > 1) {
          throw new Error(`STORE_NAME pada baris ${rowNumber} cocok dengan beberapa toko. Isi CODE_STORE untuk menentukan toko.`);
        }
        matchedStore = byName[0];
      }
      if (!matchedStore) throw new Error(`Toko pada baris ${rowNumber} tidak ditemukan. Periksa CODE_STORE atau STORE_NAME.`);
      if (isAdminStoreName(matchedStore.name)) {
        throw new Error(`"Admin" bukan nama toko yang valid pada baris ${rowNumber}.`);
      }
      storeId = matchedStore.id;
      resolvedStoreName = matchedStore.name;
    }

    accounts.push({
      row_number: rowNumber,
      full_name: fullName,
      email,
      default_password: defaultPassword,
      store_id: storeId,
      store_name: resolvedStoreName,
      role
    });
  }
  if (!accounts.length) throw new Error("Tidak ada akun pada template.");
  return accounts;
}
