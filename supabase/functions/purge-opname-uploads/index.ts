import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

function jsonResponse(body: Record<string, unknown>, status: number) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

Deno.serve(async (request) => {
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed." }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Required Supabase function environment variables are missing.");
    return jsonResponse({ error: "Server configuration is incomplete." }, 500);
  }
  if (request.headers.get("apikey") !== serviceRoleKey) {
    return jsonResponse({ error: "Unauthorized." }, 401);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
  const { data: expiredUploads, error: queryError } = await adminClient
    .from("opname_uploads")
    .select("id,object_path")
    .eq("retention_policy", "one_month")
    .lte("expires_at", new Date().toISOString())
    .order("expires_at", { ascending: true })
    .limit(100);

  if (queryError) {
    console.error("Failed to query expired uploads:", queryError.message);
    return jsonResponse({ error: "Failed to query expired uploads." }, 500);
  }

  let deletedCount = 0;
  const failedUploadIds: string[] = [];
  for (const upload of expiredUploads ?? []) {
    const { error: storageError } = await adminClient.storage
      .from("opname-uploads")
      .remove([upload.object_path]);
    if (storageError) {
      console.error(`Failed to delete expired upload ${upload.id}:`, storageError.message);
      failedUploadIds.push(upload.id);
      continue;
    }

    const { error: metadataError } = await adminClient
      .from("opname_uploads")
      .delete()
      .eq("id", upload.id);
    if (metadataError) {
      console.error(`Failed to delete expired upload metadata ${upload.id}:`, metadataError.message);
      failedUploadIds.push(upload.id);
      continue;
    }
    deletedCount++;
  }

  if (failedUploadIds.length) {
    return jsonResponse({ deleted_count: deletedCount, failed_upload_ids: failedUploadIds }, 500);
  }
  return jsonResponse({ deleted_count: deletedCount }, 200);
});
