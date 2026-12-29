"use client";

import Link from "next/link";
import { useLang } from "@/components/Providers";

export function AuthHeader({ backHref, home = true }: { backHref?: string; home?: boolean }) {
  const { t, lang, setLang } = useLang();
  return (
    <header className="app">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {home ? <Link className="app-logo" href="/" title="Home"><img src="/folkpaths-logo.svg" alt="Folkpaths — Home" width={138} height={26} /></Link>
        // eslint-disable-next-line @next/next/no-img-element
        : <span className="app-logo"><img src="/folkpaths-logo.svg" alt="Folkpaths" width={138} height={26} /></span>}
      <div className="spacer" />
      {backHref && <Link className="btn sm ghost" href={backHref}>{t("back")}</Link>}
      <button className="btn sm ghost" onClick={() => setLang(lang === "en" ? "th" : "en")}>
        {lang === "en" ? "ไทย" : "EN"}
      </button>
    </header>
  );
}
