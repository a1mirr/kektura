import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { hasLocale, NextIntlClientProvider } from "next-intl";
import { getMessages, getTranslations, setRequestLocale } from "next-intl/server";
import { pickMessages } from "@/i18n/pick-messages";
import { routing } from "@/i18n/routing";
import PageShell from "@/components/PageShell";
import { findStamp } from "@/lib/stamp-lookup";
import FeedbackForm from "./FeedbackForm";

type Props = { params: Promise<{ locale: string }>; searchParams: Promise<{ stamp?: string | string[] }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  if (!hasLocale(routing.locales, locale)) notFound();
  const t = await getTranslations({ locale, namespace: "feedback" });
  return { title: t("title"), description: t("description") };
}

export default async function FeedbackPage({ params, searchParams }: Props) {
  const { locale } = await params;
  const { stamp: rawStamp } = await searchParams;
  const stamp = typeof rawStamp === "string" ? await findStamp(rawStamp).catch(() => null) : null;
  if (!hasLocale(routing.locales, locale)) notFound();
  setRequestLocale(locale);
  const t = await getTranslations("feedback");

  return (
    <PageShell variant="reading">
      <h1 className="mb-4 text-2xl font-bold text-blue-700">{t("title")}</h1>
      <p className="text-stone-700">{t("description")}</p>
      <NextIntlClientProvider messages={pickMessages(await getMessages(), ["feedback"])}>
        <FeedbackForm stamp={stamp} />
      </NextIntlClientProvider>
    </PageShell>
  );
}
