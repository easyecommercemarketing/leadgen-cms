// Styles for directory pages and the business account area (only sent to sites with settings.directory).
export const DIRECTORY_CSS = `
/* directory */
.dhero{background:var(--c-dark);color:#fff;padding:84px 0 72px;text-align:center;position:relative;overflow:hidden}
.dhero::before{content:'';position:absolute;inset:0;background:radial-gradient(60% 80% at 85% 0%,color-mix(in srgb,var(--c-primary) 30%,transparent),transparent 60%),radial-gradient(50% 70% at 0% 100%,color-mix(in srgb,var(--c-accent) 26%,transparent),transparent 60%);pointer-events:none}
.dhero .wrap{position:relative}
.dhero h1,.dhero h2{color:#fff;font-size:clamp(2.1rem,5vw,3.5rem);letter-spacing:-.02em;max-width:880px;margin:0 auto .3em}
.dhero .lead{color:rgba(255,255,255,.82);max-width:640px;margin:0 auto 30px}
.dhero .eyebrow{color:var(--c-primary)}
.popular{margin-top:22px;display:flex;flex-wrap:wrap;gap:8px;justify-content:center;align-items:center;font-size:.9rem;color:rgba(255,255,255,.7)}
.popular a{color:#fff;text-decoration:none;border:1px solid rgba(255,255,255,.28);padding:5px 13px;border-radius:99px}
.popular a:hover{background:rgba(255,255,255,.1)}
.dsearch{display:grid;grid-template-columns:1.2fr 1fr auto;gap:0;background:#fff;border-radius:calc(var(--radius) + 4px);padding:6px;box-shadow:0 18px 40px rgba(0,0,0,.18);max-width:860px;margin:18px 0 0;text-align:left;border:1px solid var(--c-border)}
.dsearch.big{margin:0 auto}
.dsearch label{display:flex;flex-direction:column;padding:6px 16px;border-right:1px solid var(--c-border)}
.dsearch label:nth-child(2){border-right:0}
.dsearch label span{font-size:.7rem;font-weight:700;text-transform:uppercase;letter-spacing:.08em;color:var(--c-muted)}
.dsearch input{border:0;font:inherit;font-size:1.02rem;padding:4px 0;outline:0;background:transparent;color:var(--c-text);width:100%}
.dsearch .btn{border-radius:var(--radius);padding:14px 34px}
@media (max-width:700px){.dsearch{grid-template-columns:1fr}.dsearch label{border-right:0;border-bottom:1px solid var(--c-border)}.dsearch .btn{margin-top:6px}}
.dhead{background:var(--c-cream);padding:34px 0 38px;border-bottom:1px solid var(--c-border)}
.dhead h1{margin:.2em 0 .35em}.dhead .lead{max-width:760px}.dhead .lead p{margin:0 0 .6em}
.dhead .ico{margin-right:10px}
.sec.tight{padding:40px 0}
.dgrid{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:36px;align-items:start}
@media (max-width:900px){.dgrid{grid-template-columns:1fr}}
.dside{display:flex;flex-direction:column;gap:22px}
.dside .towns{columns:2 120px}
.count{color:var(--c-muted);font-size:.92rem;margin:0 0 12px}
.lcard{display:grid;grid-template-columns:72px 1fr;gap:18px;background:#fff;border:1px solid var(--c-border);border-radius:var(--radius);padding:18px;margin-bottom:14px;transition:box-shadow .15s,border-color .15s}
.lcard:hover{box-shadow:0 10px 26px rgba(20,33,61,.08);border-color:color-mix(in srgb,var(--c-primary) 40%,var(--c-border))}
.lcard.feat{border:2px solid var(--c-primary);background:linear-gradient(180deg,color-mix(in srgb,var(--c-primary) 7%,#fff),#fff)}
.lcard h3{margin:0 0 2px;font-size:1.15rem}.lcard h3 a{color:var(--c-text);text-decoration:none}.lcard h3 a:hover{color:var(--c-link)}
.lc-logo{width:72px;height:72px;border-radius:12px;background:var(--c-dark);display:flex;align-items:center;justify-content:center;overflow:hidden;text-decoration:none;flex-shrink:0}
.lc-logo img{width:100%;height:100%;object-fit:contain;background:#fff}
.lc-logo span{color:#fff;font-family:var(--f-heading);font-weight:700;font-size:1.4rem;letter-spacing:.02em}
.lc-logo.big{width:96px;height:96px;border-radius:16px}.lc-logo.big span{font-size:1.9rem}
.lc-meta{font-size:.88rem;color:var(--c-muted)}.lc-meta a{color:inherit}
.lc-tag{margin:8px 0 0;font-size:.95rem}
.lc-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.chip{display:inline-flex;align-items:center;gap:6px;font-size:.86rem;font-weight:600;padding:7px 13px;border-radius:99px;background:var(--c-dark);color:#fff;text-decoration:none}
.chip.ghost{background:transparent;color:var(--c-text);border:1px solid var(--c-border)}
.chip:hover{filter:brightness(1.1)}
.badge{display:inline-block;font-size:.7rem;font-weight:700;text-transform:uppercase;letter-spacing:.07em;background:var(--c-primary);color:var(--c-primary-text);padding:3px 9px;border-radius:5px;margin-bottom:6px}
.lgrid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 18px}
@media (max-width:860px){.lgrid{grid-template-columns:1fr}}
.featured-list{margin-bottom:22px}
.empty{background:var(--c-cream);border:1px dashed var(--c-border);border-radius:var(--radius);padding:26px;margin-bottom:20px}
.empty h2{font-size:1.3rem}
.upsell{background:var(--c-dark);color:#fff;border-radius:var(--radius);padding:22px}
.upsell b{font-family:var(--f-heading);font-size:1.1rem}.upsell p{opacity:.85;font-size:.92rem;margin:.4em 0 1em}
.lcloud{margin:0 0 26px}.lcloud h2{font-size:1.2rem}
.dside .lcloud h2{font-size:1.05rem}
.n{color:var(--c-muted);font-size:.85em}
.sgroups{columns:3 240px;column-gap:36px}
.sgroups > div{break-inside:avoid;margin-bottom:24px}
.sgroups h2,.sgroups h3{font-size:1.05rem;text-transform:uppercase;letter-spacing:.06em;color:var(--c-muted);margin-bottom:.5em}
.sgroups ul{list-style:none;padding:0;margin:0}.sgroups li{padding:4px 0}
.sgroups a{color:var(--c-text);text-decoration:none}.sgroups a:hover{color:var(--c-link)}
.stiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}
@media (max-width:860px){.stiles{grid-template-columns:repeat(3,minmax(0,1fr))}}@media (max-width:560px){.stiles{grid-template-columns:repeat(2,minmax(0,1fr))}}
.stile{display:flex;flex-direction:column;align-items:flex-start;gap:6px;padding:20px;border:1px solid var(--c-border);border-radius:var(--radius);background:#fff;text-decoration:none;color:var(--c-text);transition:transform .15s,box-shadow .15s}
.stile:hover{transform:translateY(-2px);box-shadow:0 10px 24px rgba(20,33,61,.08)}
.stile .ico{font-size:1.7rem;line-height:1}.stile .ico img{width:34px;height:34px}
.stile b{font-family:var(--f-heading);font-size:1rem}.stile small{color:var(--c-muted)}
.dstats{background:var(--c-primary);color:var(--c-primary-text)}
.dstats .wrap{display:grid;grid-template-columns:repeat(3,1fr);text-align:center;padding-top:26px;padding-bottom:26px}
.dstats b{display:block;font-family:var(--f-heading);font-size:2rem;line-height:1.1}.dstats span{font-size:.9rem;opacity:.85}
.contact-card{border:1px solid var(--c-border);border-radius:var(--radius);padding:22px;background:#fff}
.contact-card h2{font-size:1.2rem}
.bizhead{display:flex;gap:22px;align-items:center}
.bizhead h1{margin:0 0 4px}
.btn.ghost{background:transparent;color:var(--c-text);border:2px solid var(--c-text)}
.plans{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:18px;align-items:stretch}
.plans.two{grid-template-columns:repeat(2,minmax(0,1fr));max-width:820px;margin:0 auto}.plans.three{grid-template-columns:repeat(3,minmax(0,1fr))}
@media (max-width:860px){.plans.two,.plans.three{grid-template-columns:1fr}}
.plan{border:1px solid var(--c-border);border-radius:calc(var(--radius) + 4px);padding:28px;background:#fff;display:flex;flex-direction:column}
.plan.hi{background:var(--c-dark);color:#fff;border-color:var(--c-dark)}.plan.hi h3{color:#fff}
.plan .price{font-family:var(--f-heading);font-size:2.4rem;font-weight:700;margin:4px 0 14px}.plan .price small{font-size:.9rem;font-weight:400;opacity:.7}
.plan ul{padding-left:1.1em;margin:0 0 22px;flex:1}.plan li{margin:.45em 0;font-size:.94rem}
.plan.hi .btn{background:var(--c-primary);color:var(--c-primary-text)}
.ticks{list-style:none;padding:0;margin:20px 0}.ticks li{padding:6px 0 6px 30px;position:relative}
.ticks li::before{content:'✓';position:absolute;left:0;top:5px;width:20px;height:20px;border-radius:50%;background:var(--c-primary);color:var(--c-primary-text);font-size:.75rem;font-weight:700;display:flex;align-items:center;justify-content:center}
.form h3{font-size:1.05rem;margin:0}
.form .addon{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.3fr);gap:12px;align-items:center;padding:10px 12px;border:1px solid var(--c-border);border-radius:8px}
.form .addon .chk{margin:0;color:var(--c-text);font-size:.92rem;align-items:center}
.price-tag{font-size:.78rem;font-weight:700;background:var(--c-cream);border:1px solid var(--c-border);padding:2px 7px;border-radius:99px;margin-left:4px}
@media (max-width:560px){.form .addon{grid-template-columns:1fr}}
.form-err{background:#fdecef;color:#9b1c31;padding:10px 14px;border-radius:6px}
.total{text-align:center;margin-bottom:10px}
.small{font-size:.86rem}.muted{color:var(--c-muted)}
/* account */
.acct{padding:40px 0 70px}
.acct .panel{border:1px solid var(--c-border);border-radius:var(--radius);background:#fff;padding:22px;margin-bottom:18px}
.acct .panel h2{font-size:1.2rem;margin-bottom:.4em}
.acct table{width:100%;border-collapse:collapse;font-size:.93rem}
.acct th,.acct td{text-align:left;padding:10px 8px;border-bottom:1px solid var(--c-border);vertical-align:middle}
.acct th{font-size:.78rem;text-transform:uppercase;letter-spacing:.06em;color:var(--c-muted)}
.pill{display:inline-block;font-size:.75rem;font-weight:700;padding:2px 9px;border-radius:99px;background:var(--c-cream);border:1px solid var(--c-border)}
.pill.ok{background:#e5f6ea;border-color:#bfe5c9;color:#1d6b35}.pill.wait{background:#fff6e0;border-color:#f2dc9e;color:#7a5800}.pill.no{background:#fdecef;border-color:#f3c2cc;color:#9b1c31}
.flash{background:#e5f6ea;border:1px solid #bfe5c9;color:#1d6b35;padding:12px 16px;border-radius:8px;margin-bottom:18px}
.flash.err{background:#fdecef;border-color:#f3c2cc;color:#9b1c31}
.inline{display:inline}
.linkbtn{background:none;border:0;color:var(--c-link);text-decoration:underline;cursor:pointer;font:inherit;padding:0}
/* claiming and the verified badge */
.vtick{display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:50%;background:#1d9b5f;color:#fff;font-size:.7rem;font-weight:800;margin-left:7px;vertical-align:2px}
.vbadge{display:inline-flex;align-items:center;gap:5px;font-family:var(--f-body);font-size:.8rem;font-weight:700;background:#e3f5ec;color:#147049;border:1px solid #b8e3cc;padding:4px 11px;border-radius:99px;margin-left:12px;vertical-align:middle;letter-spacing:.01em}
.vbadge span{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;border-radius:50%;background:#1d9b5f;color:#fff;font-size:.65rem}
.verified-card{display:flex;gap:14px;align-items:flex-start;border:1px solid #b8e3cc;background:#f1faf5;border-radius:var(--radius);padding:18px}
.verified-card .vbig{flex-shrink:0;width:38px;height:38px;border-radius:50%;background:#1d9b5f;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:1.1rem}
.verified-card b{font-family:var(--f-heading);font-size:1.05rem;color:#147049}.verified-card p{margin:.3em 0 .5em;font-size:.92rem}
.claim-card{border:2px dashed color-mix(in srgb,var(--c-primary) 70%,var(--c-border));background:color-mix(in srgb,var(--c-primary) 8%,#fff);border-radius:var(--radius);padding:20px}
.claim-card b{font-family:var(--f-heading);font-size:1.1rem}.claim-card p{font-size:.92rem;margin:.4em 0 1em}

/* contact details a free listing doesn't show: greyed, and a click explains why and offers businesses that do */
.chip.off,button.chip.off{background:transparent;color:var(--c-muted,#777);border:1px dashed var(--c-border);cursor:pointer;font:inherit;font-size:.86rem;font-weight:600}
.attempts{display:grid;gap:8px;margin-top:12px}
.btn.off{opacity:.75;border-style:dashed;cursor:pointer;color:var(--c-muted,#666)}
.apop{position:relative;margin:10px 0 4px;padding:14px 40px 14px 16px;border:1px solid var(--c-border);border-left:4px solid var(--c-primary);border-radius:10px;background:#fff;font-size:.92rem;box-shadow:0 8px 22px rgba(20,33,61,.08);grid-column:1/-1}
.apop b{display:block;margin-bottom:4px}.apop ul{margin:6px 0 8px;padding-left:18px}.apop li{margin:3px 0}
.apop .x{position:absolute;top:6px;right:8px;background:none;border:0;font-size:1.3rem;line-height:1;cursor:pointer;color:var(--c-muted,#777)}
.statgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin:10px 0}
.statgrid div{border:1px solid var(--c-border);border-radius:10px;padding:10px 12px;background:#fff}
.statgrid b{display:block;font-size:1.5rem;font-family:var(--f-heading)}.statgrid span{font-size:.82rem;color:var(--c-muted,#666)}
.nudge{background:color-mix(in srgb,var(--c-primary) 14%,#fff);border-radius:8px;padding:6px 10px;margin-top:6px;font-size:.84rem;font-weight:600}
`
