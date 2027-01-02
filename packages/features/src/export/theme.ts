/**
 * 書き出したものの見た目。画面 (`ui/src/styles.css`) の明るいほうに合わせる。
 * 紙に出すものなので、明るさは端末の設定では変えない。
 */
export const THEME_CSS = `
:root { --ink: #23242b; --ink-2: #75767f; --rule: #e3e3e8; --rule-strong: #d4d4dc; --panel: #fafafb; --accent: #6e56cf; --link: #5b5bd6; --flag: #d64545; }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body {
  max-width: 776px; margin: 0 auto; padding: 40px 24px 64px; background: #fff; color: var(--ink);
  font: 15px/1.75 -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Hiragino Sans', 'Noto Sans JP', 'Noto Sans CJK JP', 'Yu Gothic UI', Meiryo, sans-serif;
  overflow-wrap: anywhere; -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
body > :first-child { margin-top: 0; }
h1, h2, h3, h4, h5, h6 { margin: 1.5em 0 .4em; line-height: 1.35; break-after: avoid; }
h1 { font-size: 26px; } h2 { font-size: 20px; } h3 { font-size: 17px; } h4, h5, h6 { font-size: 15px; }
p, .p { margin: .6em 0; }
ul, ol { margin: .6em 0; padding-left: 1.6em; }
li > :is(p, .p, ul, ol) { margin: .15em 0; }
li.task { list-style: none; }
li.task > input { float: left; width: 14px; height: 14px; margin: .4em 0 0 -1.5em; accent-color: var(--accent); }
li.is-done > :is(p, .p) { color: var(--ink-2); text-decoration: line-through; }
a { color: var(--link); }
.note-link { color: var(--link); }
hr { margin: 24px 0; border: 0; border-top: 1px solid var(--rule); }
img { max-width: 100%; height: auto; border-radius: 6px; vertical-align: middle; break-inside: avoid; }
code, pre { font-family: 'SF Mono', 'JetBrains Mono', Menlo, Consolas, 'Noto Sans Mono CJK JP', monospace; }
code { padding: 1px 5px; border-radius: 4px; background: #f5f2fa; font-size: .88em; color: #8250df; }
pre { margin: 16px 0; padding: 12px 16px; border: 1px solid var(--rule); border-radius: 10px; background: var(--panel); font-size: 12.5px; line-height: 1.6; white-space: pre-wrap; }
pre code { padding: 0; background: none; font-size: inherit; color: inherit; }
table { margin: 16px 0; border-collapse: collapse; font-size: 13.5px; }
th, td { padding: 6px 12px; border: 1px solid var(--rule-strong); text-align: left; vertical-align: top; }
th { background: var(--panel); }
tr { break-inside: avoid; }
blockquote { margin: 16px 0; padding: 2px 16px; border-left: 3px solid var(--rule-strong); color: var(--ink-2); }
.callout { --tone: #6e56cf; margin: 16px 0; padding: 8px 16px 10px; border: 1px solid color-mix(in srgb, var(--tone) 28%, #fff); border-left: 4px solid var(--tone); border-radius: 10px; background: color-mix(in srgb, var(--tone) 8%, #fff); color: var(--ink); font-size: 13.5px; break-inside: avoid; }
.callout-info { --tone: #2563eb; } .callout-tip, .callout-example { --tone: #0f9d8f; } .callout-warning { --tone: #b7791f; } .callout-danger { --tone: #dc2626; } .callout-quote { --tone: #64748b; }
.callout-title { font-weight: 700; color: var(--tone); }
mark { padding: 0 2px; border-radius: 3px; background: #fdeb9e; color: #4a3d10; }
.tag { padding: 1px 5px; border-radius: 5px; background: #f0edfb; font-size: .9em; font-weight: 600; color: #5f48be; }
.field { padding: 1px 8px; border: 1px solid var(--rule-strong); border-radius: 10px; font-size: 11.5px; color: var(--ink-2); white-space: nowrap; }
.embed { margin: 16px 0; padding: 8px 16px; border: 1px solid var(--rule); border-left: 3px solid var(--accent); border-radius: 10px; }
.embed-title + * { margin-top: .4em; }
.embed-title { break-after: avoid; font-size: 12.5px; font-weight: 600; color: var(--accent); }
.lost { color: var(--flag); font-size: .92em; }
.hint { color: var(--ink-2); font-size: 12.5px; }
.diagram { margin: 16px 0; text-align: center; break-inside: avoid; }
.diagram svg { max-width: 100%; height: auto; }
.math { margin: 16px 0; overflow-x: auto; text-align: center; break-inside: avoid; }
.footnotes { margin-top: 32px; padding-top: 8px; border-top: 1px solid var(--rule); font-size: 13px; }
.footnotes p:first-of-type { display: inline; }
.tok-comment, .tok-prolog, .tok-doctype, .tok-cdata { color: #6e7781; }
.tok-keyword, .tok-atrule, .tok-important, .tok-deleted { color: #cf222e; }
.tok-string, .tok-char, .tok-attr-value, .tok-regex { color: #0a3069; }
.tok-number, .tok-boolean, .tok-constant, .tok-property, .tok-attr-name, .tok-symbol { color: #0550ae; }
.tok-function, .tok-class-name { color: #8250df; }
.tok-tag, .tok-inserted { color: #116329; }
@page { size: A4; margin: 18mm 16mm; }
@media print {
  body { max-width: none; padding: 0; font-size: 10.5pt; }
  .math { overflow: visible; }
}
`
