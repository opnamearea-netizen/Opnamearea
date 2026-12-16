import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const defaultOrigins = [
  "https://opnamearea.pages.dev",
  "http://localhost:5173"
];

function response(
  body: Record<string, unknown>,
  status: number,
  headers: HeadersInit
) {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Content-Type", "application/json");
  return new Response(JSON.stringify(body), {
    status,
    headers: responseHeaders
  });
}

Deno.serve(async (request) => {
  const configuredOrigins = Deno.env.get("APP_ALLOWED_ORIGINS")
    ?.split(",").map(origin => origin.trim()).filter(Boolean);
  const allowedOrigins = configuredOrigins?.length ? configuredOrigins : defaultOrigins;
  const requestOrigin = request.headers.get("Origin");

  if (requestOrigin && !allowedOrigins.includes(requestOrigin)) {
    return new Response("Origin not allowed", { status: 403 });
  }

  const corsHeaders = new Headers({
    "Access-Control-Allow-Origin": requestOrigin ?? allowedOrigins[0],
    "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin"
  });

  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return response({ error: "Method not allowed." }, 405, corsHeaders);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    console.error("Required Supabase function environment variables are missing.");
    return response({ error: "Konfigurasi server belum lengkap." }, 500, corsHeaders);
  }

  const authorization = request.headers.get("Authorization");
  const accessToken = authorization?.replace(/^Bearer\s+/i, "");
  if (!accessToken || accessToken === authorization) {
    return response({ error: "Login Super Admin diperlukan." }, 401, corsHeaders);
  }

  const callerClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const { data: callerData, error: callerError } = await callerClient.auth.getUser(accessToken);
  if (callerError || !callerData.user) {
    return response({ error: "Sesi login tidak valid. Silakan masuk kembali." }, 401, corsHeaders);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const { data: callerProfile, error: profileError } = await adminClient
    .from("profiles").select("role").eq("id", callerData.user.id).maybeSingle();
  if (profileError) {
    console.error("Failed to verify caller role:", profileError.message);
    return response({ error: "Gagal memverifikasi hak akses Super Admin." }, 500, corsHeaders);
  }
  if (callerProfile?.role !== "super_admin") {
    return response({ error: "Hanya Super Admin yang dapat mendaftarkan akun." }, 403, corsHeaders);
  }

  let input: Record<string, unknown>;
  try {
    const body: unknown = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return response({ error: "Data pendaftaran tidak valid." }, 400, corsHeaders);
    }
    input = body as Record<string, unknown>;
  } catch {
    return response({ error: "Data pendaftaran tidak valid." }, 400, corsHeaders);
  }

  if (Array.isArray(input.accounts)) {
    const accounts: Array<{
      row_number: number;
      email: string;
      full_name: string;
      default_password: string;
      store_id: string | null;
      role: "tsh" | "store_leader" | "staff";
    }> = [];
    const validationErrors: Array<{ row_number: number; email?: string; message: string }> = [];
    const seenEmails = new Set<string>();

    input.accounts.forEach((value, index) => {
      const rowNumber = value && typeof value === "object" && Number.isInteger((value as Record<string, unknown>).row_number)
        ? Number((value as Record<string, unknown>).row_number)
        : index + 2;
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        validationErrors.push({ row_number: rowNumber, message: "Data akun tidak valid." });
        return;
      }
      const account = value as Record<string, unknown>;
      const email = typeof account.email === "string" ? account.email.trim().toLowerCase() : "";
      const fullName = typeof account.full_name === "string" ? account.full_name.trim() : "";
      const defaultPassword = typeof account.default_password === "string" ? account.default_password : "";
      const storeId = typeof account.store_id === "string" ? account.store_id.trim() || null : null;
      const role = account.role;
      let invalidMessage = "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !fullName) {
        invalidMessage = "Nama atau email tidak valid.";
      } else if (defaultPassword.length < 6 || defaultPassword.length > 72) {
        invalidMessage = "Password default harus 6–72 karakter.";
      } else if (role !== "tsh" && role !== "store_leader" && role !== "staff") {
        invalidMessage = "Role tidak valid.";
      } else if (role === "tsh" && storeId) {
        invalidMessage = "Akun TSH tidak ditetapkan ke toko.";
      } else if (role !== "tsh" && !storeId) {
        invalidMessage = "Toko wajib untuk Store Leader atau Karyawan.";
      } else if (seenEmails.has(email)) {
        invalidMessage = "Email duplikat di dalam template.";
      }
      if (invalidMessage) {
        validationErrors.push({ row_number: rowNumber, ...(email ? { email } : {}), message: invalidMessage });
        return;
      }
      seenEmails.add(email);
      accounts.push({
        row_number: rowNumber,
        email,
        full_name: fullName,
        default_password: defaultPassword,
        store_id: storeId,
        role: role as "tsh" | "store_leader" | "staff"
      });
    });

    if (validationErrors.length) {
      return response({ error: "Periksa kembali data akun pada template.", failures: validationErrors }, 400, corsHeaders);
    }
    const storeIds = [...new Set(accounts.flatMap(account => account.store_id ? [account.store_id] : []))];
    if (storeIds.length) {
      const { data: stores, error: storesError } = await adminClient.from("stores").select("id").in("id", storeIds);
      if (storesError) {
        console.error("Failed to verify template stores:", storesError.message);
        return response({ error: "Gagal memverifikasi toko pada template." }, 500, corsHeaders);
      }
      const validStoreIds = new Set((stores ?? []).map(store => store.id));
      for (const account of accounts) {
        if (account.store_id && !validStoreIds.has(account.store_id)) {
          validationErrors.push({
            row_number: account.row_number,
            email: account.email,
            message: "Toko tidak ditemukan."
          });
        }
      }
    }
    if (validationErrors.length) {
      return response({ error: "Periksa kembali data toko pada template.", failures: validationErrors }, 400, corsHeaders);
    }

    const created: Array<{
      id: string;
      email: string;
      full_name: string;
      role: "tsh" | "store_leader" | "staff";
      store_id: string | null;
    }> = [];
    const failures: Array<{ row_number: number; email: string; message: string }> = [];
    for (const account of accounts) {
      const { data: createdUser, error: createError } = await adminClient.auth.admin.createUser({
        email: account.email,
        password: account.default_password,
        email_confirm: true,
        user_metadata: { full_name: account.full_name }
      });
      if (createError || !createdUser.user) {
        failures.push({
          row_number: account.row_number,
          email: account.email,
          message: createError?.code === "email_exists" ? "Email sudah terdaftar." : "Akun gagal dibuat."
        });
        continue;
      }

      const { error: saveProfileError } = await adminClient.from("profiles").upsert({
        id: createdUser.user.id,
        full_name: account.full_name,
        email: account.email,
        role: account.role,
        store_id: account.store_id,
        must_change_password: true
      });
      if (saveProfileError) {
        console.error("Failed to save imported account profile:", saveProfileError.message);
        const { error: rollbackError } = await adminClient.auth.admin.deleteUser(createdUser.user.id);
        if (rollbackError) console.error("Failed to roll back imported auth user:", rollbackError.message);
        failures.push({
          row_number: account.row_number,
          email: account.email,
          message: "Profil akun gagal disimpan; akun tidak dapat digunakan."
        });
        continue;
      }
      created.push({
        id: createdUser.user.id,
        email: account.email,
        full_name: account.full_name,
        role: account.role,
        store_id: account.store_id
      });
    }
    return response({ created, failures }, 200, corsHeaders);
  }

  const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const fullName = typeof input.full_name === "string" ? input.full_name.trim() : "";
  const storeId = typeof input.store_id === "string" ? input.store_id.trim() || null : null;
  const role = input.role;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !fullName) {
    return response({ error: "Nama dan email wajib diisi dengan benar." }, 400, corsHeaders);
  }
  if (role !== "tsh" && role !== "store_leader" && role !== "staff") {
    return response({ error: "Role yang dapat didaftarkan hanya TSH, Store Leader, atau Karyawan." }, 400, corsHeaders);
  }
  if (role === "tsh" && storeId) {
    return response({ error: "Akun TSH tidak ditetapkan ke toko." }, 400, corsHeaders);
  }
  if (role !== "tsh" && !storeId) {
    return response({ error: "Toko wajib dipilih untuk role Store Leader atau Karyawan." }, 400, corsHeaders);
  }

  if (storeId) {
    const { data: store, error: storeError } = await adminClient
      .from("stores").select("id").eq("id", storeId).maybeSingle();
    if (storeError) {
      console.error("Failed to verify requested store:", storeError.message);
      return response({ error: "Gagal memverifikasi toko." }, 500, corsHeaders);
    }
    if (!store) {
      return response({ error: "Toko yang dipilih tidak ditemukan." }, 400, corsHeaders);
    }
  }

  const appUrl = Deno.env.get("APP_SITE_URL") ?? "https://opnamearea.pages.dev";
  const { data: invited, error: inviteError } = await adminClient.auth.admin.inviteUserByEmail(email, {
    data: { full_name: fullName },
    redirectTo: appUrl
  });
  if (inviteError || !invited.user) {
    if (inviteError?.code === "email_exists") {
      return response({ error: "Email tersebut sudah terdaftar." }, 409, corsHeaders);
    }
    console.error("Failed to invite account:", inviteError?.message ?? "No user returned.");
    return response({ error: inviteError?.message ?? "Undangan akun gagal dikirim." }, 400, corsHeaders);
  }

  const { error: saveProfileError } = await adminClient.from("profiles").upsert({
    id: invited.user.id,
    full_name: fullName,
    email,
    role,
    store_id: storeId,
    must_change_password: false
  });
  if (saveProfileError) {
    console.error("Failed to save invited account profile:", saveProfileError.message);
    const { error: rollbackError } = await adminClient.auth.admin.deleteUser(invited.user.id);
    if (rollbackError) {
      console.error("Failed to roll back invited auth user:", rollbackError.message);
    }
    return response({ error: "Akun undangan dibuat, tetapi profil/toko gagal disimpan. Hubungi administrator." }, 500, corsHeaders);
  }

  return response({
    user: {
      id: invited.user.id,
      email,
      full_name: fullName,
      role,
      store_id: storeId,
      must_change_password: false
    }
  }, 200, corsHeaders);
});
