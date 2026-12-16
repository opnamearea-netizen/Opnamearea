import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

const authRedirectType = typeof window === "undefined"
  ? null
  : new URLSearchParams(window.location.hash.replace(/^#/, "")).get("type")
    || new URLSearchParams(window.location.search).get("type");
export const isPasswordSetupRedirect = authRedirectType === "invite" || authRedirectType === "recovery";

export const hasSupabaseConfig = Boolean(url && key);
export const supabase = hasSupabaseConfig ? createClient(url!, key!) : null;