"use client";

import { useLocale, useTranslations } from "next-intl";

export default function SignInButton({ next = "/dashboard" }: { next?: string }) {
  const t = useTranslations("home");
  const locale = useLocale();

  async function signIn() {
    const { createClient } = await import("@/lib/supabase/client");
    await createClient().auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: `${location.origin}/auth/callback?locale=${locale}&next=${encodeURIComponent(next)}`,
      },
    });
  }

  return (
    <button
      onClick={signIn}
      className="rounded-lg bg-blue-600 px-5 py-3 font-medium text-white hover:bg-blue-700"
    >
      {t("signIn")}
    </button>
  );
}
