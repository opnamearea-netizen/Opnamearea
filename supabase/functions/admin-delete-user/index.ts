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
  return new Response(JSON.stringify(body), { status, headers: responseHeaders });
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

  let input: unknown;
  try {
    input = await request.json();
  } catch {
    return response({ error: "Data penghapusan akun tidak valid." }, 400, corsHeaders);
  }
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return response({ error: "Data penghapusan akun tidak valid." }, 400, corsHeaders);
  }
  const userId = (input as Record<string, unknown>).user_id;
  if (typeof userId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) {
    return response({ error: "ID akun tidak valid." }, 400, corsHeaders);
  }
  if (userId === callerData.user.id) {
    return response({ error: "Super Admin tidak dapat menghapus akunnya sendiri." }, 400, corsHeaders);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const { data: callerProfile, error: callerProfileError } = await adminClient
    .from("profiles").select("role").eq("id", callerData.user.id).maybeSingle();
  if (callerProfileError) {
    console.error("Failed to verify caller role:", callerProfileError.message);
    return response({ error: "Gagal memverifikasi hak akses Super Admin." }, 500, corsHeaders);
  }
  if (callerProfile?.role !== "super_admin") {
    return response({ error: "Hanya Super Admin yang dapat menghapus akun." }, 403, corsHeaders);
  }

  const { data: targetProfile, error: targetProfileError } = await adminClient
    .from("profiles").select("role").eq("id", userId).maybeSingle();
  if (targetProfileError) {
    console.error("Failed to load target profile:", targetProfileError.message);
    return response({ error: "Gagal memuat akun yang akan dihapus." }, 500, corsHeaders);
  }
  if (!targetProfile) {
    return response({ error: "Akun tidak ditemukan." }, 404, corsHeaders);
  }
  if (targetProfile.role === "super_admin") {
    const { count, error: countError } = await adminClient
      .from("profiles").select("id", { count: "exact", head: true }).eq("role", "super_admin");
    if (countError) {
      console.error("Failed to count Super Admin profiles:", countError.message);
      return response({ error: "Gagal memverifikasi jumlah Super Admin." }, 500, corsHeaders);
    }
    if ((count ?? 0) <= 1) {
      return response({ error: "Tidak dapat menghapus Super Admin terakhir." }, 409, corsHeaders);
    }
  }

  const banDuration = "876000h";
  const { error: banError } = await adminClient.auth.admin.updateUserById(userId, {
    ban_duration: banDuration
  });
  if (banError) {
    console.error("Failed to revoke target account login:", banError.message);
    return response({ error: "Gagal mencabut akses login akun." }, 500, corsHeaders);
  }

  const { data: deletedProfile, error: deleteError } = await adminClient
    .from("profiles").delete().eq("id", userId).select("id").maybeSingle();
  if (deleteError || !deletedProfile) {
    const { error: rollbackError } = await adminClient.auth.admin.updateUserById(userId, {
      ban_duration: "none"
    });
    if (rollbackError) console.error("Failed to roll back account ban:", rollbackError.message);
    if (deleteError) {
      console.error("Failed to remove target profile:", deleteError.message);
      return response({ error: "Akses login dicabut, tetapi profil akun gagal dihapus." }, 500, corsHeaders);
    }
    return response({ error: "Akun tidak ditemukan." }, 404, corsHeaders);
  }

  return response({ success: true }, 200, corsHeaders);
});
