import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import { validatePublicEnvironment } from "./public-environment.js";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, "../..", "VITE_");
  if (mode === "public") validatePublicEnvironment(env);
  const siteUrl = env.VITE_SITE_URL ?? "";
  return {
    define: { "import.meta.env.VITE_DEMO_MODE": JSON.stringify("false") },
    envDir: "../..", plugins: [react(), {
      name: "public-site-metadata",
      transformIndexHtml(html) {
        if (mode !== "public") return html;
        return { html, tags: [
          { tag: "link", attrs: { rel: "canonical", href: siteUrl }, injectTo: "head" },
          { tag: "meta", attrs: { property: "og:url", content: siteUrl }, injectTo: "head" },
          { tag: "meta", attrs: { property: "og:image", content: new URL("/images/libswiftride-monrovia-hero.png", siteUrl).href }, injectTo: "head" }
        ] };
      },
      generateBundle() {
        if (mode !== "public") return;
        const origin = new URL(siteUrl).origin;
        const paths = ["/", "/about", "/services", "/county-travel", "/safety", "/business", "/drive", "/leadership", "/leadership/jerry-toe", "/leadership/matthew-gaye", "/contact", "/faq", "/investors"];
        this.emitFile({ type: "asset", fileName: "robots.txt", source: `User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n` });
        this.emitFile({ type: "asset", fileName: "sitemap.xml", source: `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map(path => `<url><loc>${origin}${path}</loc></url>`).join("")}</urlset>` });
      }
    }],
    build: { sourcemap: false },
  };
});
