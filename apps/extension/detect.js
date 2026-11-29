/**
 * Runs inside the page (via chrome.scripting.executeScript), so it must not use anything from
 * outside this function. Reads what the page says about the paper, in this order:
 * Highwire `citation_*` tags, Dublin Core / PRISM / bepress, JSON-LD, known URL patterns, then a
 * DOI anywhere near the top of the page. Returns plain data only.
 */
export function detectPaper() {
  const DOI = /\b(10\.\d{4,9}\/[^\s"'<>]+)/i;
  const clean = (s) => (s || "").replace(/\s+/g, " ").trim();
  const cleanDoi = (s) => {
    const m = DOI.exec(decodeURIComponent(s || ""));
    return m ? m[1].replace(/[.,;:)\]}>]+$/, "") : "";
  };
  const metas = (...names) => {
    const out = [];
    for (const el of document.querySelectorAll("meta[name], meta[property]")) {
      const key = (el.getAttribute("name") || el.getAttribute("property") || "").toLowerCase();
      if (names.includes(key)) {
        const v = clean(el.getAttribute("content"));
        if (v) out.push(v);
      }
    }
    return out;
  };
  const first = (...names) => metas(...names)[0] || "";
  const abs = (href) => {
    if (!href) return "";
    try {
      return new URL(href, location.href).href;
    } catch {
      return "";
    }
  };

  const isPdf = document.contentType === "application/pdf";
  const info = {
    url: location.href,
    isPdf,
    title: "",
    authors: [],
    year: undefined,
    journal: "",
    doi: "",
    pdfUrl: isPdf ? location.href : "",
    pdfUrls: isPdf ? [location.href] : [],
    source: "",
  };
  if (isPdf) {
    info.title = clean(document.title);
    info.doi = cleanDoi(location.href);
    info.source = "pdf";
    return info;
  }

  // 1. Highwire Press tags (most publishers, Google Scholar's format).
  info.title = first("citation_title");
  info.authors = metas("citation_author");
  info.doi = cleanDoi(first("citation_doi"));
  info.journal = first("citation_journal_title", "citation_conference_title");
  const date = first("citation_publication_date", "citation_date", "citation_online_date");
  const citedPdf = first("citation_pdf_url");
  info.pdfUrl = citedPdf ? abs(citedPdf) : "";
  if (info.title) info.source = "citation tags";

  // 2. Dublin Core, PRISM, bepress.
  if (!info.doi) info.doi = cleanDoi(first("dc.identifier", "dc.identifier.doi", "prism.doi", "bepress_citation_doi", "dc.relation"));
  if (!info.title) info.title = first("dc.title", "prism.title");
  if (info.authors.length === 0) info.authors = metas("dc.creator", "dc.contributor", "bepress_citation_author");
  if (!info.journal) info.journal = first("prism.publicationname", "dc.source");
  const dcDate = date || first("dc.date", "prism.publicationdate", "dc.date.issued", "bepress_citation_date");

  // 3. JSON-LD.
  if (!info.doi || !info.title) {
    for (const script of document.querySelectorAll('script[type="application/ld+json"]')) {
      let data;
      try {
        data = JSON.parse(script.textContent || "");
      } catch {
        continue;
      }
      const items = Array.isArray(data) ? data : data["@graph"] || [data];
      for (const item of items) {
        const type = [].concat(item && item["@type"]).join(" ");
        if (!/Article|ScholarlyArticle|Report|Thesis|Chapter/.test(type)) continue;
        if (!info.title) info.title = clean(item.headline || item.name);
        if (!info.doi) info.doi = cleanDoi(JSON.stringify([item.identifier, item["@id"], item.sameAs, item.url]));
        if (info.authors.length === 0) info.authors = [].concat(item.author || []).map((a) => clean(typeof a === "string" ? a : a && a.name)).filter(Boolean);
      }
    }
  }

  // 4. Known URL patterns.
  const arxiv = /arxiv\.org\/(?:abs|pdf)\/([0-9]{4}\.[0-9]{4,5}|[a-z-]+\/[0-9]{7})/i.exec(location.href);
  if (arxiv) {
    const id = arxiv[1];
    if (!info.doi) info.doi = `10.48550/arXiv.${id}`;
    if (!info.pdfUrl) info.pdfUrl = `https://arxiv.org/pdf/${id}`;
    info.source = info.source || "arXiv";
  }
  if (!info.doi && /(^|\.)doi\.org$/.test(location.hostname)) info.doi = cleanDoi(location.pathname);
  if (!info.doi) info.doi = cleanDoi(location.href);

  // 5. A doi.org link or a DOI in the page's first part.
  if (!info.doi) {
    const link = document.querySelector('a[href*="doi.org/10."]');
    info.doi = cleanDoi(link ? link.getAttribute("href") : "") || cleanDoi((document.body && document.body.innerText ? document.body.innerText : "").slice(0, 5000));
  }

  // Every likely PDF link, best first. Publishers' own tags are sometimes stale (Springer's
  // citation_pdf_url can 404 while its "Download PDF" button works), so the extension tries
  // them in order until one returns a real PDF. Supplementary files are skipped.
  const supplementary = /esm|moesm|supplement|suppl_|additional[\s_-]?file|appendix/i;
  const candidates = [];
  const add = (href) => {
    const u = abs(href);
    if (u && /^https?:/.test(u) && !supplementary.test(u) && !candidates.includes(u)) candidates.push(u);
  };
  add(info.pdfUrl);
  const label = (a) => `${a.textContent || ""} ${a.getAttribute("aria-label") || ""} ${a.getAttribute("title") || ""}`;
  for (const a of document.querySelectorAll("a[href]")) {
    if (/\b(download|view|full[\s-]?text|article)\b[^.]{0,20}\bpdf\b|^\s*pdf\s*$/i.test(label(a)) && !supplementary.test(label(a))) add(a.getAttribute("href"));
  }
  const typed = document.querySelector('link[type="application/pdf"]');
  if (typed) add(typed.getAttribute("href"));
  for (const a of document.querySelectorAll('a[href$=".pdf"], a[href*="/pdf/"]')) add(a.getAttribute("href"));
  info.pdfUrls = candidates.slice(0, 5);
  info.pdfUrl = info.pdfUrls[0] || "";

  if (!info.title) info.title = clean(first("og:title") || document.title);
  const year = /\b(1[5-9]\d\d|20\d\d)\b/.exec(dcDate || "");
  info.year = year ? Number(year[1]) : undefined;
  info.source = info.source || (info.doi ? "DOI on the page" : "page title");
  info.authors = info.authors.slice(0, 200);
  return info;
}

/**
 * Also runs inside the page: downloads the PDF with the page's own cookies, so a Uni-ID
 * (Shibboleth) session or the university VPN applies. Returns base64, or why it failed.
 */
export async function fetchPdfInPage(url, maxBytes) {
  try {
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 60000);
    const res = await fetch(url, { credentials: "include", signal: abort.signal, redirect: "follow" });
    if (!res.ok) {
      clearTimeout(timer);
      return { ok: false, reason: `http ${res.status}` };
    }
    if (!res.url.startsWith("https:") && !/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(res.url)) {
      clearTimeout(timer);
      return { ok: false, reason: "insecure" };
    }
    const buf = new Uint8Array(await res.arrayBuffer());
    clearTimeout(timer);
    if (buf.length > maxBytes) return { ok: false, reason: "too large" };
    const head = String.fromCharCode(...buf.subarray(0, 5));
    if (head !== "%PDF-") return { ok: false, reason: /html/i.test(res.headers.get("content-type") || "") ? "login page" : "not a pdf" };
    let s = "";
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return { ok: true, base64: btoa(s), size: buf.length };
  } catch (e) {
    return { ok: false, reason: e && e.name === "AbortError" ? "timeout" : "network" };
  }
}
