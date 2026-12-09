import { articlePath, POLICY_PATH, type CrawlPolicy } from "../../../shared/policy.js";
import { articles } from "./articles.js";
import type { JournalSnapshot } from "./journal.js";

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]!);
}

const link = (href: string, label: string): string =>
  `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;

function document(title: string, content: string, stylesheet = false, header = ""): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>${stylesheet ? '<link rel="stylesheet" href="/dashboard.css">' : ""}</head>
<body>${header}<main>${content}</main></body></html>`;
}

export function articleHtml(article: { title: string; paragraphs: readonly string[] }): string {
  return document(article.title, `<article><header><p>Sample content</p>
<h1>${escapeHtml(article.title)}</h1></header>
${article.paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join("\n")}</article>`);
}

type Explorer = {
  transaction: (hash: string) => string;
  token: (badge: string) => string;
  account: (owner: string) => string;
};

type ChainStatus = "Verified" | "Broken" | "Unavailable";

const articleTitles = new Map<string, string>(articles.map(({ slug, title }) => [slug, title]));
const unitsPerCcd = 1_000_000n;
const externalArrow = '<span class="external-arrow" aria-hidden="true">↗</span>';

function ccdValue(units: bigint): string {
  const fraction = (units % unitsPerCcd).toString().padStart(6, "0").replace(/0+$/, "");
  return `${(units / unitsPerCcd).toLocaleString("en-US")}${fraction ? `.${fraction}` : ""}`;
}

function amountLabel(units: bigint, asset: string): string {
  return asset === "CCD" ? `${ccdValue(units)} CCD` : `${units.toLocaleString("en-US")} ${asset} atomic units`;
}

function addTotal(totals: Map<string, bigint>, asset: string, units: bigint): void {
  totals.set(asset, (totals.get(asset) ?? 0n) + units);
}

function shorten(value: string, head: number, tail: number): string {
  return value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
}

function explorerLink(href: string, label: string, fullLabel: string, arrow = ""): string {
  return `<a href="${escapeHtml(href)}" title="${escapeHtml(fullLabel)}">${escapeHtml(label)}${arrow}</a>`;
}

function ownerLink(explorer: Explorer, owner: string): string {
  return explorerLink(explorer.account(owner), shorten(owner, 6, 5), `Owner account ${owner}`);
}

function badgeLink(explorer: Explorer, badge: string): string {
  return explorerLink(explorer.token(badge), shorten(badge, 7, 5), `Agent badge ${badge}`);
}

function priceLabel({ articles, asset }: CrawlPolicy): string {
  const amounts = articles.map(({ amount }) => BigInt(amount));
  let min = amounts[0];
  let max = amounts[0];
  for (const amount of amounts) {
    if (amount < min) min = amount;
    if (amount > max) max = amount;
  }
  if (min === max) return amountLabel(min, asset);
  return asset === "CCD" ? `${ccdValue(min)}–${ccdValue(max)} CCD` : `${min}–${max} ${asset} atomic units`;
}

function accessFlow(snapshot: JournalSnapshot, explorer: Explorer, policy: CrawlPolicy, blocked: number): string {
  const crawlers = new Map<string, { owners: Set<string>; totals: Map<string, bigint> }>();
  const pages = new Map<string, { rates: Set<string>; visits: number }>();
  const totals = new Map<string, bigint>([["CCD", 0n]]);
  for (const { slug, badge, owner, amount, asset } of snapshot.payments) {
    const units = BigInt(amount);
    const crawler = crawlers.get(badge) ?? { owners: new Set<string>(), totals: new Map<string, bigint>() };
    crawler.owners.add(owner);
    addTotal(crawler.totals, asset, units);
    crawlers.set(badge, crawler);
    const page = pages.get(slug) ?? { rates: new Set<string>(), visits: 0 };
    page.rates.add(amountLabel(units, asset));
    page.visits++;
    pages.set(slug, page);
    addTotal(totals, asset, units);
  }

  const crawlerCards = [...crawlers].map(([badge, { owners, totals }]) => `
<li><div class="crawler-card">
  <span class="icon-tile"><span class="icon icon-crawler" aria-hidden="true"></span></span>
  <div class="crawler-info">
    <div class="card-title">${badgeLink(explorer, badge)}</div>
    <p class="meta">Owner ${[...owners].map((owner) => ownerLink(explorer, owner)).join(", ")}</p>
    <span class="verification"><span aria-hidden="true">✓</span> Verified by Concordium</span>
  </div>
  <div class="crawler-total">${[...totals].map(([asset, units]) =>
    `<strong>${escapeHtml(amountLabel(units, asset))}</strong>`).join("")}<span class="meta">Total</span></div>
</div></li>`).join("");

  const pageCards = [...pages].map(([slug, { rates, visits }]) => `
<li><div class="page-card">
  <span class="icon-tile"><span class="icon icon-page" aria-hidden="true"></span></span>
  <div>
    <div class="card-title">${escapeHtml(articleTitles.get(slug) ?? slug)}</div>
    <p class="meta">${escapeHtml([...rates].join(" / "))} per visit</p>
  </div>
  <span class="visit-count">${visits} ${visits === 1 ? "visit" : "visits"}</span>
</div></li>`).join("");

  return `<section class="access" aria-labelledby="access-title">
  <h1 id="access-title">Access flow</h1>
  <p class="access-description">Paid visits and payments are verifiable on CCDExplorer.</p>
  <p class="access-description"><strong>Verified by Concordium:</strong> the crawler's badge is active in the Agent Registry and its Agent Card matches the hash on chain.</p>
  <div class="flow-grid${snapshot.payments.length ? " has-payments" : ""}">
    <section class="lane crawlers">
      <h2 class="band">${crawlers.size} Paying ${crawlers.size === 1 ? "crawler" : "crawlers"}</h2>
      ${crawlerCards ? `<ul class="flow-list crawler-list" role="list">${crawlerCards}</ul>`
        : '<p class="empty-card">No paying crawlers yet.</p>'}
    </section>
    <section class="lane gate">
      <h2 class="band">Gate</h2>
      <div class="gate-card">
        <span class="icon-tile"><span class="icon icon-lock" aria-hidden="true"></span></span>
        <p class="gate-title">Page gate</p>
        <p class="gate-price"><strong>${escapeHtml(priceLabel(policy))}</strong> <span>per page</span></p>
        <a class="policy-link" href="${POLICY_PATH}">View crawl policy ${externalArrow}</a>
      </div>
    </section>
    <section class="lane pages">
      <h2 class="band">Pages read</h2>
      ${pageCards ? `<ul class="flow-list page-list" role="list">${pageCards}</ul>`
        : '<p class="empty-card">No paid pages yet.</p>'}
    </section>
    <section class="lane earnings">
      <h2 class="band">Total earned</h2>
      <div class="earnings-card">${[...totals].map(([asset, units]) =>
        `<strong>${escapeHtml(amountLabel(units, asset))}</strong>`).join("")}<span>Testnet</span></div>
    </section>
    <div class="blocked-card">
      <span class="icon-tile"><span class="icon icon-blocked" aria-hidden="true"></span></span>
      <span>Anonymous scrapers</span><strong>${blocked.toLocaleString("en-US")} blocked</strong>
    </div>
    <div class="blocked-path" aria-hidden="true"><span></span></div>
  </div>
</section>`;
}

function receiptsTable({ payments, anchors }: JournalSnapshot, explorer: Explorer): string {
  let anchorIndex = 0;
  const rows = payments.map(({ slug, amount, asset, badge, owner, txHash, sequence }) => {
    while (anchors[anchorIndex] && anchors[anchorIndex].through < sequence) anchorIndex++;
    const anchor = anchors[anchorIndex];
    const anchorLink = anchor && anchor.from <= sequence
      ? explorerLink(explorer.transaction(anchor.txHash), shorten(anchor.txHash, 4, 4),
        `Anchor transaction ${anchor.txHash}`, externalArrow)
      : '<span class="meta">not anchored yet</span>';
    return `<tr>
  <th scope="row"><div class="receipt-page">
    <span class="icon icon-page" aria-hidden="true"></span>
    <div>${link(articlePath(slug), articleTitles.get(slug) ?? slug)}<span class="meta">${escapeHtml(slug)}</span></div>
  </div></th>
  <td class="receipt-amount"><span title="${escapeHtml(amount)} atomic units of ${escapeHtml(asset)}">${escapeHtml(amountLabel(BigInt(amount), asset))}</span></td>
  <td>${badgeLink(explorer, badge)}<span class="meta">Owner ${ownerLink(explorer, owner)}</span></td>
  <td>${explorerLink(explorer.transaction(txHash), shorten(txHash, 4, 4), `Payment transaction ${txHash}`, externalArrow)}</td>
  <td>${anchorLink}</td>
</tr>`;
  });

  return `<div class="table-scroll" role="region" aria-label="Paid visit receipts" tabindex="0">
<table aria-labelledby="receipts-title"><thead><tr>
  <th scope="col">Page</th><th scope="col">Amount</th><th scope="col">Crawler</th>
  <th scope="col">On-chain proof</th><th scope="col">Anchor</th>
</tr></thead><tbody>${rows.join("") || '<tr><td colspan="5">No paid visits yet.</td></tr>'}</tbody></table>
</div>`;
}

export function dashboardHtml(
  snapshot: JournalSnapshot | undefined, explorer: Explorer, status: ChainStatus,
  { policy, blocked }: { policy: CrawlPolicy; blocked: number }
): string {
  const header = `<header class="site-header">
  <div class="header-inner">
    <div class="brand">PageReceipt</div>
    <nav aria-label="Concordium network">
      <span>Concordium Testnet</span>
      <a href="https://ccdexplorer.io/testnet">CCDExplorer ${externalArrow}</a>
    </nav>
  </div>
</header>`;
  return document("PageReceipt publisher dashboard", `<div class="dashboard">
  ${snapshot ? accessFlow(snapshot, explorer, policy, blocked) : ""}
  <section class="receipts" aria-labelledby="receipts-title">
    <header class="receipts-header">
      <${snapshot ? "h2" : "h1"} id="receipts-title">Receipts</${snapshot ? "h2" : "h1"}>
      <div class="receipt-controls">
        <p class="chain-status${status === "Verified" ? " verified" : ""}">Receipt chain: ${status}</p>
        ${snapshot ? '<form method="post" action="/admin/anchor"><button type="submit">Anchor new receipts</button></form>' : ""}
      </div>
    </header>
    ${snapshot ? receiptsTable(snapshot, explorer) : ""}
  </section>
</div>`, true, header);
}
