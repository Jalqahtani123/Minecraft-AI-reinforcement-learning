'use strict';
// Dashboard stylesheet, served from memory at /style.css by bot/viewer.js.
module.exports = String.raw`/* PVP RL dashboard. Strict grid: top bar (56px) / hero KPIs / arena strip (40px) / 3D view. Dark, thin lines, no textures. */
:root {
  --bg: #090d16; --panel: #0d1422; --panel2: #111a2b; --line: #1e293b; --text: #cbd5e1; --dim: #64748b;
  --cyan: #22d3ee; --red: #ff4757; --blue: #38bdf8; --green: #2ed573; --amber: #fbbf24;
  --mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --z-view: 1; --z-hud: 10; --z-drawer: 20; --z-notice: 30; --z-modal: 50;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html, body { margin: 0; height: 100%; overflow: hidden; overflow-x: hidden; background: var(--bg); color: var(--text);
  font: 13px/1.35 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; -webkit-text-size-adjust: 100%; }
button { font: inherit; color: var(--text); background: var(--panel2); border: 1px solid var(--line); border-radius: 6px;
  padding: 6px 9px; cursor: pointer; white-space: nowrap; touch-action: manipulation; }
button:hover:not(:disabled) { border-color: var(--cyan); }
button:disabled { opacity: 0.5; cursor: not-allowed; }
button.on { border-color: var(--cyan); color: #fff; box-shadow: inset 0 0 0 1px var(--cyan); }
button.mini { padding: 1px 7px; margin-left: 4px; font: 10px var(--mono); letter-spacing: 0; text-transform: none; border-radius: 999px; }
button.ghost { background: transparent; }
button.primary { background: var(--cyan); color: #04111a; border-color: var(--cyan); font-weight: 700; }
select, input[type="text"], input[type="search"], textarea, input:not([type]), input[type="number"], input[type="file"] { font: 13px var(--mono); color: #fff; background: #060b14;
  border: 1px solid var(--line); border-radius: 6px; padding: 6px 8px; max-width: 100%; }
body.spectator [data-control], body:not(.thispc) [data-thispc] { display: none !important; }

#app { display: grid; grid-template-rows: auto auto 40px minmax(0, 1fr); height: 100vh; height: 100dvh; width: 100%; overflow: hidden; }

/* row 1: top bar */
#topbar { display: flex; align-items: center; gap: 10px; height: 56px; padding: 0 12px; background: var(--panel);
  border-bottom: 1px solid var(--line); overflow-x: auto; overflow-y: hidden; scrollbar-width: thin; position: relative; z-index: var(--z-hud); }
.brand { flex: none; font-weight: 800; letter-spacing: 2px; color: #fff; font-size: 16px; }
.brand span { color: var(--cyan); }
.pills { display: flex; gap: 6px; flex: none; align-items: center; }
.pill { flex: none; padding: 2px 9px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel2); min-width: 58px; }
.pill label { display: block; font-size: 9px; line-height: 1.1; color: var(--dim); text-transform: uppercase; letter-spacing: 1px; }
.pill b { font: 700 13px var(--mono); color: #fff; white-space: nowrap; }
#pill-hw b { color: var(--green); }
#pill-hw.cpu b { color: var(--amber); }
.pill.live { min-width: 0; font-size: 11px; border-radius: 999px; }
.pill.live.on { color: var(--green); border-color: var(--green); }
.pill.live.off { color: var(--red); border-color: var(--red); }
.actions { display: flex; gap: 5px; margin-left: auto; flex: none; align-items: center; }

/* row 3: the stage toolbar (Arena | Camera | Fighter | Theater): one row, docked above the arena view */
#arenas { display: flex; align-items: center; gap: 6px; height: 40px; padding: 0 12px; overflow-x: auto; overflow-y: hidden; white-space: nowrap;
  background: var(--bg); border-bottom: 1px solid var(--line); scrollbar-width: thin; scrollbar-color: #2a3a55 transparent;
  overscroll-behavior-x: contain; position: relative; z-index: var(--z-hud); }
#arenas > * { flex: none; }
.sb-arena { display: inline-flex; align-items: center; gap: 5px; }
.sb-label { color: var(--dim); font-size: 11px; }
#arena-pick { font: 12px var(--mono); padding: 3px 6px; field-sizing: content; min-width: 6.5em; }
#arena-pick:disabled { opacity: .85; }

/* row 3: 3D view and overlays */
#stage-area { position: relative; min-height: 0; overflow: hidden; }
#scene { position: absolute; inset: 0; z-index: var(--z-view); }
#scene canvas { display: block; width: 100%; height: 100%; touch-action: none; }
#labels, #flashes { position: absolute; inset: 0; pointer-events: none; overflow: hidden; z-index: var(--z-hud); }

#notices { position: absolute; top: 10px; left: 50%; transform: translateX(-50%); width: min(720px, calc(100% - 24px));
  display: flex; flex-direction: column; gap: 8px; z-index: var(--z-notice); pointer-events: none; }
#notices > * { pointer-events: auto; }
.banner { display: flex; gap: 10px; align-items: flex-start; padding: 10px 12px; background: #28090f; border: 1px solid var(--red);
  border-radius: 10px; color: #fde2e4; }
.banner b { color: #fff; font-size: 14px; }
.banner p { margin: 4px 0; }
.banner small { color: #fca5a5; font: 10px var(--mono); word-break: break-all; }
.banner.info { background: #081e28; border-color: var(--cyan); color: #cffafe; }
.banner.info small { color: var(--dim); }
.banner.ok { background: #062417; border-color: var(--green, #22c55e); color: #dcfce7; }
.banner.ok b { color: #bbf7d0; }
.banner.ok small { color: var(--dim); }
.banner > div { flex: 1; min-width: 0; }

/* bottom HUD: TEAM A | TEAM B | live keys docked as one strip along the bottom edge of the arena view, all three the same
   height (the keys panel is a 3 x 2 block, never a tall column floating up into the arena); it stops short of the open drawer */
#hud-left { position: absolute; left: 10px; bottom: 10px; display: flex; flex-wrap: wrap; align-items: stretch; gap: 8px;
  max-width: calc(100% - 20px); z-index: var(--z-hud); pointer-events: none; }
#stage-area:has(#drawer:not(.closed)) #hud-left { max-width: calc(100% - 412px); }
#teams { display: flex; align-items: stretch; gap: 8px; }
.team { background: rgba(13, 20, 34, 0.88); border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px; width: 190px; box-sizing: border-box; }
.team h4 { margin: 0 0 4px; font-size: 11px; letter-spacing: 1px; }
.team.a h4 { color: var(--red); }
.team.b h4 { color: var(--blue); }
.hp { display: grid; grid-template-columns: 72px 1fr 34px; align-items: center; gap: 6px; font-size: 11px; margin: 2px 0; }
.hp .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.hp .bar { height: 6px; background: #1e293b; border-radius: 3px; overflow: hidden; }
.hp .bar i { display: block; height: 100%; }
.team.a .hp .bar i { background: var(--red); }
.team.b .hp .bar i { background: var(--blue); }
.hp .cd { height: 2px; background: var(--cyan); margin-top: 1px; }
.hp.out { opacity: 0.35; }
.hp .num { font-family: var(--mono); text-align: right; }
#keys { display: grid; grid-template-rows: auto auto; grid-auto-flow: column; align-content: center; align-items: center; justify-items: center;
  gap: 3px 8px; padding: 5px 8px; background: rgba(13, 20, 34, 0.88); border: 1px solid var(--line); border-radius: 8px; box-sizing: border-box; }
#keys .row { display: flex; gap: 3px; }
#keys kbd { min-width: 26px; padding: 3px 5px; text-align: center; font: 11px var(--mono); color: var(--dim); border: 1px solid var(--line);
  border-radius: 4px; background: #0b1220; transition: background 60ms, color 60ms; }
#keys kbd.wide { min-width: 52px; }
#keys kbd.down { background: var(--cyan); color: #04111a; border-color: var(--cyan); }
#keys small { color: var(--dim); font-size: 10px; max-width: 110px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* 2-column Live Reward & Penalty Feed: its own row of the bottom HUD, directly beneath the TEAM A / TEAM B cards (same widths) */
#reward-feed { order: 3; flex: 1 0 100%; display: flex; flex-direction: column; gap: 4px; pointer-events: none; }
.rf-head { display: flex; align-items: center; gap: 10px; width: 388px; max-width: 100%; font-size: 10.5px; color: var(--dim);
  letter-spacing: .06em; text-transform: uppercase; }
.rf-head b { color: var(--text); font-weight: 700; }
.rf-toggle { display: inline-flex; align-items: center; gap: 4px; margin-left: auto; pointer-events: auto; text-transform: none; letter-spacing: 0; cursor: pointer; }
.rf-toggle input { margin: 0; accent-color: var(--cyan); }
.rf-cols { display: grid; grid-template-columns: repeat(2, 190px); gap: 8px; max-width: 100%; }
.rf-col { min-width: 0; padding: 5px 8px; background: rgba(13, 20, 34, 0.88); border: 1px solid var(--line); border-radius: 8px; box-sizing: border-box; }
.rf-col h5 { margin: 0 0 3px; font-size: 10.5px; letter-spacing: 1px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rf-col.red h5 { color: var(--red); }
.rf-col.blue h5 { color: var(--blue); }
.rf-items { list-style: none; margin: 0; padding: 0; height: 75px; overflow: hidden; }
.rf-items li { display: flex; align-items: center; gap: 5px; height: 15px; font: 10.5px var(--mono); white-space: nowrap; animation: rf-in .25s ease-out; }
.rf-items li .rf-r { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; color: var(--text); }
.rf-items li .rf-n { color: var(--dim); }
.rf-badge { flex: none; min-width: 42px; padding: 0 4px; border-radius: 4px; text-align: right; font-weight: 700; }
.rf-badge.good { background: rgba(46, 213, 115, .16); color: var(--green); }
.rf-badge.bad { background: rgba(255, 71, 87, .16); color: var(--red); }
.rf-counts { display: flex; flex-wrap: wrap; gap: 2px 6px; margin-top: 3px; padding-top: 3px; border-top: 1px solid var(--line); font: 9.5px var(--mono); color: var(--dim); }
.rf-counts span.good b { color: var(--green); } .rf-counts span.bad b { color: var(--red); }
.rf-empty { color: var(--dim); font: 10px var(--mono); }
@keyframes rf-in { from { opacity: 0; transform: translateX(-4px); } to { opacity: 1; transform: none; } }
body.declutter #flashes { display: none; } /* the feed keeps every reward; the floating 3D labels are hidden */
body.match-view #reward-feed, body.screen-view #reward-feed { display: none; }

.label { position: absolute; transform: translate(-50%, -100%); font: 11px var(--mono); white-space: nowrap; padding: 1px 5px;
  border-radius: 4px; background: rgba(9, 13, 22, 0.75); border: 1px solid var(--line); }
.label.a { color: #ff8fa3; }
.label.b { color: #7dd3fc; }
.label .badge { margin-left: 4px; color: var(--amber); }
.label.out { opacity: 0.4; }
.flash { position: absolute; transform: translate(-50%, -100%); font: 700 13px var(--mono); animation: rise 1.3s ease-out forwards; text-shadow: 0 0 6px #000; }
.flash.pos { color: var(--green); }
.flash.neg { color: var(--red); }
@keyframes rise { from { opacity: 1; margin-top: 0; } to { opacity: 0; margin-top: -46px; } }

/* right drawer (closed by default, never covers the top bar or the arena strip) */
#drawer { position: absolute; top: 0; right: 0; bottom: 0; width: min(380px, 100%); z-index: var(--z-drawer); display: flex; flex-direction: column;
  background: var(--panel); border-left: 1px solid var(--line); transition: transform 0.18s ease; }
#drawer.closed { transform: translateX(100%); visibility: hidden; transition: transform 0.18s ease, visibility 0s 0.18s; }
.drawer-body { flex: 1; overflow-y: auto; overflow-x: hidden; padding: 4px 14px 16px; -webkit-overflow-scrolling: touch; }
.drawer-body h3 { font-size: 12px; text-transform: uppercase; letter-spacing: 1px; color: #e2e8f0; margin: 16px 0 6px; }
.drawer-body h3 small { display: block; text-transform: none; letter-spacing: 0; color: var(--dim); font-weight: 400; }
.drawer-body select { width: 100%; }
.drawer-body input[type="text"], #hw-custom { width: 100%; margin-top: 6px; }
label.field { display: flex; flex-direction: column; gap: 4px; color: var(--dim); font-size: 12px; margin-bottom: 8px; }
.buttons { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0; }
.hint { color: var(--dim); margin: 6px 0; }
#hw-active { font: 11px var(--mono); color: #a7f3d0; word-break: break-word; }
.status { min-height: 18px; font-size: 12px; color: var(--dim); word-break: break-word; }
.status.err { color: var(--red); }
.status.ok { color: var(--green); }
#rewards fieldset { border: 1px solid var(--line); border-radius: 8px; margin: 6px 0; padding: 4px 8px 8px; min-width: 0; }
#rewards legend { color: var(--dim); font-size: 11px; padding: 0 4px; }
.rw { display: grid; grid-template-columns: minmax(0, 1fr) 84px 64px; gap: 6px; align-items: center; margin: 4px 0; }
.rw span { font-size: 12px; }
.rw span.pos { color: #a7f3d0; }
.rw span.neg { color: #fecdd3; }
.rw input[type="range"] { width: 100%; min-width: 0; accent-color: var(--cyan); }
.rw input[type="number"] { width: 100%; min-width: 0; padding: 2px 4px; font-size: 12px; }
.share-row { display: flex; gap: 6px; }
.share-row input { flex: 1; min-width: 0; }
.toggles { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 10px; }
.toggles label { display: flex; align-items: center; gap: 5px; cursor: pointer; }
.toggles input { accent-color: var(--cyan); }

/* modals */
.modal { position: fixed; inset: 0; z-index: var(--z-modal); display: flex; align-items: center; justify-content: center; padding: 16px;
  background: rgba(4, 8, 16, 0.6); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); overflow: hidden; }
.modal-box { position: relative; width: 100%; max-width: 960px; max-height: calc(100vh - 32px); max-height: calc(100dvh - 32px); overflow-y: auto;
  overflow-x: hidden; padding: 22px; background: #0a101c; border: 1px solid var(--line); border-radius: 14px; }
.modal-box.narrow { max-width: 560px; }
.modal-box h2 { margin: 0 0 12px; text-align: center; color: #fff; font-size: 20px; letter-spacing: 1px; }
.modal-close { position: absolute; top: 8px; right: 8px; font-size: 20px; line-height: 1; padding: 2px 9px; }
.sub { text-align: center; color: var(--dim); }
.card { display: flex; flex-direction: column; gap: 8px; align-items: center; justify-content: flex-start; text-align: center; white-space: normal;
  padding: 18px 14px; border-radius: 12px; background: #0e1626; min-width: 0; }
.card b { font-size: 16px; color: #fff; }
.card span { color: var(--text); font-size: 12.5px; }
.card:hover:not(:disabled), .card.on { border-color: var(--cyan); box-shadow: 0 0 0 1px var(--cyan); }
.panel { margin-top: 14px; padding: 14px; border: 1px solid var(--cyan); border-radius: 12px; background: #0b1322;
  display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 10px 14px; align-items: end; }
.panel.one { grid-template-columns: minmax(0, 1fr); border-color: var(--line); }
.panel label { display: flex; flex-direction: column; gap: 4px; color: var(--dim); font-size: 12px; min-width: 0; }
.panel input, .panel select { font-size: 15px; padding: 9px; width: 100%; }
.panel label.check { flex-direction: row; align-items: center; grid-column: 1 / -1; }
.panel label.check input { width: auto; }
.panel .hint, .panel .f8, .panel .steps { grid-column: 1 / -1; margin: 0; }
button.giant { grid-column: 1 / -1; padding: 14px; font-size: 18px; font-weight: 800; letter-spacing: 2px; color: #04111a; background: var(--cyan);
  border: 0; border-radius: 12px; }
button.giant.small { font-size: 14px; padding: 10px; letter-spacing: 1px; }
.steps { list-style: none; padding: 0; display: grid; gap: 8px; }
.steps li { display: flex; gap: 10px; align-items: flex-start; }
.steps li > b { flex: none; width: 26px; height: 26px; display: grid; place-items: center; border-radius: 50%; background: var(--cyan); color: #04111a; }
.f8 { padding: 10px; border-radius: 8px; border: 1px solid var(--amber); color: #fde68a; background: rgba(60, 40, 0, 0.35); }
.binds { grid-column: 1 / -1; }
.binds table { width: 100%; border-collapse: collapse; font-size: 12px; }
.binds td { padding: 2px 6px; }
.binds kbd { font: 700 12px var(--mono); padding: 1px 6px; border: 1px solid var(--cyan); border-radius: 4px; }
.f8k { font: 700 13px var(--mono); padding: 1px 6px; border: 1px solid var(--amber); border-radius: 4px; }
#screen-vision.locked { color: var(--green, #3ddc84); font-weight: 700; }
.rows { list-style: none; margin: 8px 0; padding: 0; display: grid; gap: 6px; }
/* name + meta first, buttons after them; the buttons wrap onto their own line when the drawer is narrow (a grid row used to
   squeeze the name to 0 px and the meta to one word per line beside a wide button column) */
.rows li { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; justify-content: space-between; padding: 8px 10px;
  border: 1px solid var(--line); border-radius: 8px; background: var(--panel2); }
.rows li > :first-child { flex: 1 1 200px; min-width: 0; }
.rows .btns { flex: 0 1 auto; }
.rows li.active { border-color: var(--green); }
.rows li.sparring { border-color: var(--amber); }
.rows .nm { font: 12px var(--mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #fff; }
.rows .meta { color: var(--dim); font-size: 11px; }
.rows .btns { display: flex; flex-wrap: wrap; gap: 6px; justify-content: flex-end; }
#pin-dialog { background: #0b1322; color: var(--text); border: 1px solid var(--cyan); border-radius: 12px; width: min(360px, 92vw); z-index: var(--z-modal); }
#pin-dialog::backdrop { background: rgba(0, 0, 0, 0.6); }
#pin-dialog h3 { margin: 0 0 6px; color: #fff; }
#pin-input { width: 100%; text-align: center; letter-spacing: 12px; font-size: 26px; margin: 8px 0; }
#pin-dialog .buttons { justify-content: flex-end; }

/* Simple / Advanced mode (saved in localStorage; body[data-ui]) */
body[data-ui="simple"] .adv { display: none !important; }
.modeswitch { display: flex; flex: none; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.modeswitch button { border: 0; border-radius: 0; background: transparent; color: var(--dim); }
body[data-ui="simple"] .modeswitch [data-ui="simple"], body[data-ui="advanced"] .modeswitch [data-ui="advanced"] { background: var(--cyan); color: #04111a; font-weight: 700; }

/* row 2: hero KPI cards + quick controls */
#hero { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 18px; padding: 8px 12px; background: var(--bg);
  border-bottom: 1px solid var(--line); max-height: 34vh; overflow-y: auto; overflow-x: hidden; position: relative; z-index: var(--z-hud); }
.kpis { display: grid; grid-template-columns: repeat(4, minmax(104px, 1fr)); gap: 8px; flex: 1 1 460px; min-width: 0; }
.kpi { padding: 6px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--panel); min-width: 0; }
.kpi label { display: block; font-size: 10px; text-transform: uppercase; letter-spacing: 1px; color: var(--dim); }
.kpi b { display: block; font: 800 24px/1.15 var(--mono); color: #fff; white-space: nowrap; }
.kpi small { display: block; font-size: 10px; color: var(--dim); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.quick { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 12px; flex: 1 1 420px; min-width: 0; }
.seg { display: flex; align-items: center; gap: 4px; }
.seg span, .slider { color: var(--dim); font-size: 11px; text-transform: uppercase; letter-spacing: 1px; }
.slider { display: flex; align-items: center; gap: 6px; }
/* Arenas: 1-60 dropdown + - / + steppers + Auto (touch-friendly, 34 px targets) */
.arena-ctl { gap: 4px; }
.arena-ctl select, .arena-ctl .step { min-height: 34px; box-sizing: border-box; border: 1px solid var(--line2); border-radius: var(--radius-sm); background: var(--panel3); color: #fff; font: 700 13px var(--mono); letter-spacing: 0; text-transform: none; }
.arena-ctl select { min-width: 4.2em; padding: 0 6px; text-align: center; cursor: pointer; }
.arena-ctl .step { min-width: 34px; padding: 0 8px; cursor: pointer; touch-action: manipulation; }
.arena-ctl .step:hover:not(:disabled), .arena-ctl select:hover { border-color: var(--cyan); }
.arena-ctl .step:disabled { opacity: .4; cursor: default; }
.arena-ctl .step.auto { font: 700 11px var(--mono); }
.arena-ctl .step.auto.on { background: rgba(56, 214, 240, .18); border-color: var(--cyan); color: var(--cyan); box-shadow: 0 0 0 1px rgba(56, 214, 240, .35) inset; }
/* Manual Curriculum Stage Selector (hero + Control Hub > Brains): 1/6-6/6 + Auto */
.stage-ctl { gap: 4px; }
.stage-select, .stage-auto { min-height: 34px; box-sizing: border-box; border: 1px solid var(--line2); border-radius: var(--radius-sm); background: var(--panel3);
  color: #fff; font: 700 12px var(--mono); letter-spacing: 0; text-transform: none; cursor: pointer; }
.stage-select { padding: 0 6px; }
.stage-auto { min-width: 44px; padding: 0 8px; }
.stage-auto.on { background: rgba(56, 214, 240, .18); border-color: var(--cyan); color: var(--cyan); box-shadow: 0 0 0 1px rgba(56, 214, 240, .35) inset; }
.stage-select:hover, .stage-auto:hover { border-color: var(--cyan); }
.hub-stage { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; margin: 8px 0; padding: 8px 10px; border: 1px solid var(--line);
  border-radius: 8px; background: var(--panel2); }
.hub-stage .meta { flex: 1 1 100%; }
.drill-locks { display: flex; flex-wrap: wrap; gap: 4px 12px; flex: 1 1 100%; font-size: 12px; }
.drill-locks label { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; }
#drill-select { max-width: 100%; }
#quick-status { flex-basis: 100%; min-height: 0; margin: 0; }
#quick-status:empty { display: none; }

.tabs.sub { padding: 6px 0 0; margin-bottom: 6px; }

/* drawer tabs, telemetry, charts */
.tabs { display: flex; gap: 4px; padding: 8px 10px 0; border-bottom: 1px solid var(--line); flex: none; overflow-x: auto; }
.tabs button { border-bottom-left-radius: 0; border-bottom-right-radius: 0; border-bottom: 0; background: transparent; color: var(--dim); }
.tabs button.on { color: #fff; background: var(--panel2); border-color: var(--cyan); box-shadow: none; }
.modal-box > .tabs { padding: 0; margin: 6px 0; }
.tab[hidden] { display: none !important; }
.stats { display: grid; grid-template-columns: auto 1fr; gap: 4px 12px; margin: 0; font-size: 12px; }
.stats dt { color: var(--dim); }
.stats dd { margin: 0; font-family: var(--mono); color: #fff; text-align: right; word-break: break-word; }
.stats dd.warn { color: var(--amber); }
.stats dd.bad { color: var(--red); }
.workers { display: flex; flex-wrap: wrap; gap: 4px; }
.workers span { font: 10px var(--mono); padding: 2px 6px; border-radius: 4px; border: 1px solid var(--line); color: var(--dim); }
.workers span.ok { color: var(--green); border-color: var(--green); }
.workers span.starting { color: var(--amber); border-color: var(--amber); }
.workers span.stalled { color: var(--red); border-color: var(--red); }
.workers span.parked { opacity: .45; border-style: dashed; }
.chart { margin: 8px 0; border: 1px solid var(--line); border-radius: 8px; padding: 6px 8px; background: var(--panel2); }
.chart-h { display: flex; justify-content: space-between; font-size: 11px; color: var(--dim); }
.chart-h b { font-family: var(--mono); color: #fff; }
.chart canvas { display: block; width: 100%; height: 90px; }
.buttons.sticky { position: sticky; bottom: -16px; padding: 8px 0; background: var(--panel); z-index: 2; }
.rw.dirty span::after, .cb.dirty > span::after { content: " *"; color: var(--amber); }
.cb { display: grid; grid-template-columns: minmax(0, 1fr) 84px 64px; gap: 6px; align-items: center; margin: 4px 0; }
.cb > span { font-size: 12px; }
.cb input[type="range"] { width: 100%; min-width: 0; accent-color: var(--cyan); }
.cb input[type="number"] { width: 100%; min-width: 0; padding: 2px 4px; font-size: 12px; }
.cb.wide { grid-template-columns: minmax(0, 1fr) auto; }
#combat fieldset { border: 1px solid var(--line); border-radius: 8px; margin: 6px 0; padding: 4px 8px 8px; min-width: 0; }
#combat legend { color: var(--dim); font-size: 11px; padding: 0 4px; }

@media (max-width: 760px) {
  .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .kpi b { font-size: 20px; }
  #hud-left { bottom: 8px; }
  .modal-box { padding: 16px; }
  .pill label { display: none; }
  .pill { min-width: 0; }
  #drawer { width: 100%; }
  .team { width: 150px; }
}

/* Brains manager */
form.inline { display: flex; gap: 6px; margin: 8px 0; }
form.inline input { flex: 1; min-width: 0; }
#skill-list .cat { color: var(--cyan); font-size: 10px; text-transform: uppercase; letter-spacing: .06em; }
#skill-list li.mode-off .nm { color: var(--dim); }
#skill-list li.mode-frozen { border-color: var(--cyan); }
#skill-list .badge { font-size: 10px; padding: 2px 6px; border: 1px solid var(--cyan); border-radius: 4px; color: var(--cyan); }
#skill-list select { min-width: 150px; }

/* ====================================================================================================
   Premium layer: refined tokens, tabular numerals, cohesive controls, connection badge, dialogs.
   (Overrides the structural rules above; layout is unchanged.)
   ==================================================================================================== */
:root {
  --bg: #070a12; --panel: #0b111d; --panel2: #101827; --panel3: #162033; --line: #1b2638; --line2: #263349;
  --text: #d5dde8; --dim: #7a8aa3; --cyan: #38d6f0; --red: #ff5468; --green: #34d399; --amber: #fbbf24;
  --radius: 10px; --radius-sm: 7px; --ease: 140ms cubic-bezier(.2, .7, .2, 1);
  --shadow: 0 8px 30px rgba(0, 0, 0, .45), 0 1px 0 rgba(255, 255, 255, .03) inset;
}
html, body { font: 13px/1.4 Inter, "Segoe UI Variable", "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, sans-serif; letter-spacing: .005em; -webkit-font-smoothing: antialiased; }
b, output, .kpi b, .pill b, .hp .num, #save-chip, .rw input, .cb input, td, small { font-variant-numeric: tabular-nums; }
.kpi b, .pill b, output, .hp .num { font-feature-settings: "tnum" 1, "zero" 0; }
:focus-visible { outline: 2px solid var(--cyan); outline-offset: 2px; }
button, select, input { transition: border-color var(--ease), background var(--ease), box-shadow var(--ease), color var(--ease), transform var(--ease); }
button { border-radius: var(--radius-sm); padding: 7px 12px; font-weight: 550; background: var(--panel2); border-color: var(--line2); }
button:hover:not(:disabled) { border-color: var(--cyan); background: var(--panel3); }
button:active:not(:disabled) { transform: translateY(1px); }
button.primary { background: linear-gradient(180deg, #4ee0f6, #22bfdc); color: #03121a; border-color: #22bfdc; box-shadow: 0 2px 14px rgba(56, 214, 240, .25); }
button.primary:hover:not(:disabled) { background: linear-gradient(180deg, #6be8fb, #2dcbe8); }
button.danger { background: rgba(255, 84, 104, .12); border-color: var(--red); color: #ffd4da; }
button.danger:hover:not(:disabled) { background: var(--red); color: #fff; }
select, input[type="text"], input[type="search"], textarea, input:not([type]), input[type="number"], input[type="file"] { border-radius: var(--radius-sm); background: #060a12; border-color: var(--line2); padding: 7px 9px; }
select:hover, input:hover { border-color: #3a4c6a; }
input[type="range"] { accent-color: var(--cyan); }

#topbar { background: linear-gradient(180deg, #0d1422, #0b111d); border-bottom: 1px solid var(--line); box-shadow: 0 1px 0 rgba(255, 255, 255, .02) inset; }
.brand { font-weight: 800; letter-spacing: .16em; font-size: 14px; }
.brand span { color: var(--cyan); }
.pill { background: var(--panel2); border: 1px solid var(--line); border-radius: var(--radius-sm); }
.modeswitch { background: #060a12; border: 1px solid var(--line2); border-radius: 999px; padding: 2px; display: inline-flex; gap: 2px; }
.modeswitch button { border: 0; border-radius: 999px; background: transparent; padding: 5px 14px; color: var(--dim); }
body[data-ui="simple"] .modeswitch [data-ui="simple"], body[data-ui="advanced"] .modeswitch [data-ui="advanced"] { background: var(--cyan); color: #03121a; box-shadow: none; }
/* compact mode switch (Training / 1v1 Match / Screen Control): the only way modes change, no startup prompt */
.modeswitch.go button { padding: 5px 11px; }
.modeswitch.go button.on { background: var(--green, #22c55e); color: #03121a; font-weight: 700; }
.modeswitch.go button:disabled { opacity: .45; }
/* 1v1 Match (no training): score and both team brains in the HUD while it runs */
.matchscore { position: absolute; top: -26px; left: 0; white-space: nowrap; font-weight: 700; font-size: 12px; letter-spacing: .04em; color: var(--text, #e5e7eb); }
.matchscore[hidden] { display: none; }
body.match-mode #teams { position: relative; margin-top: 26px; }
body.match-mode .team.a h4 { color: #f87171; }
body.match-mode .team.b h4 { color: #60a5fa; }
body.match-mode .slider:has(#brain-select) { display: none; }
/* a match learns and saves nothing: hide the training-only controls (Save Brain, arena count, reward preset, skill train / freeze) */
body.match-mode #btn-save, body.match-mode #arena-ctl, body.match-mode .slider:has(#preset-select), body.match-mode #core-skills { display: none; }
/* Stage panels (Screen Control, the 1v1 Match setup): take the place of the 3D view (the arena canvas and its HUD are hidden,
   never covered) */
body.screen-view #scene, body.screen-view #labels, body.screen-view #flashes, body.screen-view #hud-left,
body.match-view #scene, body.match-view #labels, body.match-view #flashes, body.match-view #hud-left,
body.takeover-view #scene, body.takeover-view #labels, body.takeover-view #flashes, body.takeover-view #hud-left,
body.guide-view #scene, body.guide-view #labels, body.guide-view #flashes, body.guide-view #hud-left { display: none; }
body.screen-view #pov-switch, body.match-view #pov-switch, body.takeover-view #pov-switch, body.guide-view #pov-switch,
body.screen-view #pov-eyes, body.match-view #pov-eyes, body.takeover-view #pov-eyes, body.guide-view #pov-eyes,
body.screen-view #theater-btn, body.match-view #theater-btn, body.takeover-view #theater-btn, body.guide-view #theater-btn,
body.screen-view #pov-frame, body.match-view #pov-frame, body.takeover-view #pov-frame, body.guide-view #pov-frame { display: none; }
.stage-panel { position: absolute; inset: 0; z-index: var(--z-hud); overflow-y: auto; padding: 14px 16px 18px; display: flex; flex-direction: column; gap: 12px;
  background: radial-gradient(1200px 500px at 50% -10%, rgba(56, 214, 240, .06), transparent 60%), var(--bg); }
.stage-panel[hidden] { display: none; }
#stage-area:has(#drawer:not(.closed)) .stage-panel { right: 392px; }
.screen-head { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; }
/* Mode Guide (Simple mode, idle): four read-only cards; hovering one lights up its top-bar button */
.mg-lead { margin: 0; flex: 1 1 260px; min-width: 0; }
.mg-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; }
.mg-card { border: 1px solid var(--line, #1f2a37); border-radius: 10px; padding: 12px 14px; background: rgba(255, 255, 255, .02); min-width: 0; outline: none; }
.mg-card:hover, .mg-card:focus-visible { border-color: rgba(56, 214, 240, .55); background: rgba(56, 214, 240, .05); }
.mg-card h3 { margin: 0 0 6px; font-size: 15px; color: #fff; }
.mg-card p { margin: 0 0 8px; font-size: 12.5px; line-height: 1.45; color: var(--muted, #9aa7b4); }
.mg-card dl, .mg-metrics dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 3px 10px; margin: 0; font-size: 12px; }
.mg-card dt, .mg-metrics dt { color: var(--accent, #38d6f0); font-weight: 600; }
.mg-card dd, .mg-metrics dd { margin: 0; color: var(--text, #e5edf5); }
.mg-metrics { border-top: 1px solid var(--line, #1f2a37); padding-top: 10px; }
.mg-metrics h3 { margin: 0 0 6px; font-size: 13px; color: #fff; }
#mode-go button.glow { box-shadow: 0 0 0 2px rgba(56, 214, 240, .85), 0 0 16px rgba(56, 214, 240, .45); color: #fff; }
.starter { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid rgba(250, 204, 21, .45); border-radius: 10px; background: rgba(250, 204, 21, .06); font-size: 12.5px; }
.starter[hidden] { display: none; }
.starter > div { flex: 1 1 280px; min-width: 0; }
.screen-head h2 { margin: 0; font-size: 18px; color: #fff; }
.screen-live { display: flex; flex-wrap: wrap; gap: 8px; flex: 1 1 auto; min-width: 0; }
.screen-live .pill b { white-space: normal; font-size: 12px; }
#screen-vision.locked { color: var(--green, #22c55e); }
.screen-body { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); gap: 14px; align-items: start; }
.screen-preview { margin: 0; display: grid; gap: 6px; }
.screen-preview figcaption { color: var(--dim); font-size: 12px; }
#screen-debug { width: 100%; border: 1px solid var(--line2, #333); border-radius: 8px; display: block; background: #000; }
#screen-debug[hidden] { display: none; }
.screen-preview:has(#screen-debug[hidden]) { aspect-ratio: 16 / 9; border: 1px dashed var(--line2, #333); border-radius: 8px; place-items: center; padding: 16px; text-align: center; }
#screen-status { min-height: 1.2em; }
/* Bot Takeover: Virtual Controller */
.tk-body { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 14px; align-items: start; }
.tk-left { display: grid; gap: 10px; }
.tk-pad { position: relative; aspect-ratio: 16 / 9; border: 1px dashed var(--line2, #333); border-radius: 10px; display: grid; place-items: center; padding: 16px; text-align: center;
  color: var(--dim); font-size: 12px; cursor: crosshair; background: radial-gradient(400px 220px at 50% 50%, rgba(56, 214, 240, .07), transparent 70%), #05080f; outline: none; }
.tk-pad:focus-visible, .tk-pad.locked { border: 1px solid var(--cyan, #38d6f0); box-shadow: 0 0 0 2px rgba(56, 214, 240, .25) inset; }
.tk-pad.locked #tk-pad-note { visibility: hidden; }
.tk-pad.brain { border-color: var(--green, #22c55e); }
.tk-cross { position: absolute; left: 50%; top: 50%; width: 18px; height: 18px; transform: translate(-50%, -50%); pointer-events: none;
  background: linear-gradient(#e5edf7, #e5edf7) center / 2px 100% no-repeat, linear-gradient(#e5edf7, #e5edf7) center / 100% 2px no-repeat; opacity: .8; }
#tk-pad-note { max-width: 46ch; margin: 0; }
.tk-hotbar { display: grid; grid-template-columns: repeat(9, minmax(0, 1fr)); gap: 4px; }
.tk-slot { display: grid; place-items: center; gap: 1px; padding: 6px 0; border-radius: 6px; border: 1px solid var(--line2, #333); background: var(--panel2); color: #e5edf7; font-weight: 700; font-size: 13px; cursor: pointer; min-width: 0; }
.tk-slot small { font-size: 10px; font-weight: 500; color: var(--dim); overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.tk-slot.on { border-color: var(--cyan, #38d6f0); box-shadow: 0 0 0 1px var(--cyan, #38d6f0) inset; }
.tk-right { display: grid; gap: 10px; }
#tk-toggle.brain { background: var(--green, #22c55e); color: #04120a; }
.tk-keys { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.tk-key, .tk-mouse b { min-width: 34px; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--line2, #333); background: var(--panel2); color: var(--dim); font-weight: 700; font-size: 12px; text-align: center; }
.tk-key { cursor: pointer; user-select: none; touch-action: none; }
.tk-key.on, .tk-mouse b.on { background: var(--green, #22c55e); color: #04120a; border-color: var(--green, #22c55e); }
.tk-mouse { display: inline-flex; gap: 6px; margin-left: auto; }
.tk-chat { display: flex; gap: 6px; }
.tk-chat input { flex: 1 1 auto; min-width: 0; }
#takeover-status { min-height: 1.2em; }
body.spectator #takeover-panel > .view-only { display: block; }
@media (max-width: 900px) { .tk-body { grid-template-columns: minmax(0, 1fr); } }
@media (max-width: 900px) { .screen-body { grid-template-columns: minmax(0, 1fr); } #stage-area:has(#drawer:not(.closed)) .stage-panel { right: 0; } }

/* connection badge */
.conn { display: inline-flex; align-items: center; gap: 8px; height: 30px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--line2); background: var(--panel2); font-size: 12px; font-weight: 600; white-space: nowrap; }
.conn i { width: 8px; height: 8px; border-radius: 50%; background: var(--amber); box-shadow: 0 0 0 0 rgba(251, 191, 36, .5); animation: pulse 1.6s infinite; }
.conn.connected { border-color: rgba(52, 211, 153, .5); color: #b6f3d9; }
.conn.connected i { background: var(--green); animation: none; box-shadow: 0 0 8px rgba(52, 211, 153, .7); }
.conn.offline { border-color: rgba(255, 84, 104, .55); color: #ffc4cc; }
.conn.offline i { background: var(--red); animation: none; }
@keyframes pulse { 70% { box-shadow: 0 0 0 7px rgba(251, 191, 36, 0); } 100% { box-shadow: 0 0 0 0 rgba(251, 191, 36, 0); } }
@media (prefers-reduced-motion: reduce) { .conn i { animation: none; } * { transition: none !important; } }

/* hero: KPI cards + quick controls */
#hero { background: var(--bg); border-bottom: 1px solid var(--line); gap: 12px; padding: 12px 14px; }
.kpi { background: linear-gradient(180deg, var(--panel2), var(--panel)); border: 1px solid var(--line); border-radius: var(--radius); padding: 10px 14px; box-shadow: var(--shadow); }
.kpi label { text-transform: uppercase; letter-spacing: .1em; font-size: 10px; color: var(--dim); font-weight: 650; }
.kpi b { font-size: 26px; font-weight: 700; letter-spacing: -.01em; color: #fff; }
.kpi small { color: var(--dim); }
.quick { gap: 8px 10px; }
.slider, .seg { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius-sm); padding: 4px 9px; }
.coreline { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-top: 8px; }
.coreskills { display: flex; flex-wrap: wrap; gap: 8px; }
.coreskill { display: inline-flex; align-items: center; gap: 8px; padding: 4px 6px 4px 12px; background: var(--panel); border: 1px solid var(--line2); border-left: 3px solid var(--cyan); border-radius: var(--radius-sm); font-weight: 650; }
.coreskill.mode-frozen { border-left-color: #a78bfa; }
.coreskill.mode-off { border-left-color: var(--dim); color: var(--dim); }
.coreskill select { border: 0; background: var(--panel3); padding: 5px 8px; font: 12px var(--mono); }
.savechip { display: inline-flex; align-items: center; gap: 8px; padding: 5px 12px; border-radius: 999px; border: 1px solid var(--line2); background: var(--panel); color: var(--dim); font-size: 12px; max-width: 100%; }
.savechip i { width: 7px; height: 7px; border-radius: 50%; background: var(--dim); flex: none; }
.savechip.ok { color: #c9f4e1; border-color: rgba(52, 211, 153, .35); }
.savechip.ok i { background: var(--green); }
.savechip.bad { color: #ffc4cc; border-color: rgba(255, 84, 104, .5); }
.savechip.bad i { background: var(--red); }
.savechip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* stage, drawer, cards, banners, dialogs */
#stage-area { border-top: 1px solid var(--line); }
#drawer { background: rgba(11, 17, 29, .96); backdrop-filter: blur(10px); border-left: 1px solid var(--line2); box-shadow: var(--shadow); }
.drawer-body h3 { letter-spacing: .02em; font-size: 14px; }
.card, .rows li, #skill-list li { border-radius: var(--radius); }
.card { background: var(--panel2); border: 1px solid var(--line); }
.card:hover:not(:disabled), .card.on { border-color: var(--cyan); box-shadow: 0 0 0 1px var(--cyan) inset; }
.banner { border-radius: var(--radius); box-shadow: var(--shadow); backdrop-filter: blur(6px); }
.modal-box { background: var(--panel); border: 1px solid var(--line2); border-radius: 14px; box-shadow: 0 24px 80px rgba(0, 0, 0, .6); }
.modal-box h2 { letter-spacing: -.01em; }
#confirm-dialog, #pin-dialog { background: var(--panel); color: var(--text); border: 1px solid var(--line2); border-radius: 14px; box-shadow: 0 24px 80px rgba(0, 0, 0, .65); padding: 20px 22px; width: min(420px, calc(100vw - 32px)); }
#confirm-dialog::backdrop { background: rgba(3, 6, 12, .66); backdrop-filter: blur(3px); }
#confirm-dialog h3 { margin: 0 0 6px; font-size: 16px; color: #fff; }
#confirm-dialog p { margin: 0 0 16px; color: var(--dim); }
#confirm-dialog .buttons { display: flex; justify-content: flex-end; gap: 8px; }
#confirm-input { display: block; width: 100%; margin: -6px 0 16px; padding: 6px 8px; font: inherit; color: var(--text); background: var(--panel2); border: 1px solid var(--line); border-radius: 6px; }
#skill-list li.mode-active { border-left: 3px solid var(--cyan); }
#skill-list li.mode-frozen { border-left: 3px solid #a78bfa; }
#skill-list li.mode-off { border-left: 3px solid var(--line2); }
#skill-list .badge { border-radius: 999px; padding: 2px 9px; }

/* status banners step aside for the open drawer instead of covering its tabs */
#stage-area:has(#drawer:not(.closed)) #notices { left: calc((100% - 392px) / 2); width: min(720px, calc(100% - 416px)); }
@media (max-width: 760px) { #stage-area:has(#drawer:not(.closed)) #notices { display: none; } }

/* Drawer tabs: locked panes show a view-only note to spectators instead of an empty panel */
.view-only { display: none; }
body.spectator .tab[data-locked] > :not(.view-only) { display: none !important; }
body.spectator .tab[data-locked] > .view-only { display: block; }
#drawer-close { flex: none; font-size: 18px; line-height: 1; padding: 4px 10px; margin-right: 2px; }
.tabs button[role="tab"] { flex: none; }

/* Responsive header: wraps instead of clipping off either edge (desktop, phone, Tailscale) */
#topbar { height: auto; min-height: 56px; flex-wrap: wrap; row-gap: 6px; padding: 6px 12px; overflow: visible; }
#topbar .pills { flex-wrap: wrap; }
@media (max-width: 760px) {
  #topbar { gap: 6px; padding: 6px 8px; }
  .actions { margin-left: 0; flex-wrap: wrap; }
  .pill label { display: block; }
  #drawer { width: 100%; max-width: 100%; }
}
@media (max-width: 360px) { #topbar { gap: 4px; padding: 6px 4px; } .pill { padding: 2px 6px; } .modeswitch button { padding: 6px 7px; } }

/* Live key HUD owner toggle + reward breakdown */
.rbreak { width: 100%; border-collapse: collapse; font: 11px var(--mono); }
.rbreak th { text-align: right; color: var(--dim); font-weight: 400; padding: 2px 4px; }
.rbreak th:first-child, .rbreak td:first-child { text-align: left; }
.rbreak td { padding: 3px 4px; text-align: right; border-top: 1px solid var(--line); }
.rbreak td:first-child { color: var(--text); overflow: hidden; text-overflow: ellipsis; }
.rbreak .pos { color: var(--green); } .rbreak .neg { color: var(--red); }
.rbreak td.dim { color: var(--dim); text-align: left; }
.league td:first-child { max-width: 150px; white-space: nowrap; }
.stability td:last-child { white-space: normal; max-width: 220px; }

/* Portrait phones: no empty band above the arena. Hero controls scroll in one row, the 3D canvas takes the rest. */
@media (max-width: 760px) and (orientation: portrait) {
  #hero { max-height: none; flex-wrap: nowrap; overflow-x: auto; overflow-y: hidden; padding: 4px 8px; gap: 6px; }
  .kpis { flex: none; grid-template-columns: repeat(4, 78px); gap: 4px; }
  .kpi { padding: 2px 6px; }
  .kpi b { font-size: 15px; }
  .kpi small { display: none; }
  .quick { flex: none; flex-wrap: nowrap; }
  #hero .coreline { display: none; } /* skills stay one tap away in the drawer's Skills tab */
  #arenas { height: 32px; }
  #app { grid-template-rows: auto auto 32px minmax(0, 1fr); }
  #stage-area { border-top: 0; }
  #keys { padding: 3px; transform-origin: left bottom; transform: scale(.85); }
  #keys kbd { min-width: 22px; padding: 2px 4px; }
}

/* narrow screens: nothing in the header or the drawer tab bar is cut off */
.conn { min-width: 0; max-width: 100%; }
.conn span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#drawer > .tabs { flex-wrap: wrap; row-gap: 4px; overflow-x: visible; } /* every tab stays reachable, no sideways scrolling */
@media (max-width: 760px) {
  .actions button { padding: 5px 7px; }
}

/* the page itself never scrolls sideways (a focused control used to drag the whole dashboard off the left edge) */
html, body, #app, #stage-area { overflow: hidden; overflow: clip; }
@media (max-width: 760px) {
  .actions { flex: 1 1 100%; flex-wrap: wrap; margin-left: 0; min-width: 0; }
  #topbar > * { min-width: 0; }
  #topbar .pills { flex: 1 1 100%; flex-wrap: wrap; min-width: 0; }
  .conn span { max-width: 62vw; }
}

/* Compact HUD (desktop, 1280 px windows and 125-150 % Windows display scaling): the KPI cards sit 8 px under the top bar and
   the arena strip 8 px under the hero, with no empty band; every button and select keeps its whole text (wraps, never clips). */
@media (min-width: 761px) {
  #topbar { min-height: 46px; padding: 5px 10px; gap: 8px; row-gap: 5px; }
  .brand { font-size: 14px; letter-spacing: .14em; }
  #topbar .modeswitch button { padding: 4px 10px; font-size: 12px; }
  .pill { padding: 1px 8px; min-width: 0; }
  .pill b { font-size: 12px; }
  .conn { height: 26px; padding: 0 10px; font-size: 11px; }
  .actions { flex: 0 1 auto; flex-wrap: wrap; justify-content: flex-end; row-gap: 4px; min-width: 0; }
  .actions > button { padding: 5px 10px; font-size: 12px; }
  #mode-go { flex-wrap: wrap; }

  #hero { display: grid; grid-template-columns: minmax(330px, 3fr) minmax(0, 8fr); grid-template-areas: "kpis quick" "kpis core";
    align-items: start; gap: 8px 10px; padding: 8px 10px; max-height: none; overflow: visible; }
  #hero > .kpis { grid-area: kpis; align-self: stretch; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-rows: 1fr; gap: 6px 8px; } /* 2 x 2 beside the controls */
  #hero > .quick { grid-area: quick; }
  #hero > .coreline { grid-area: core; margin-top: 0; gap: 8px; }
  .kpi { padding: 5px 10px; display: flex; flex-direction: column; justify-content: center; }
  .kpi label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .kpi b { font-size: 20px; line-height: 1.2; }
  .quick { gap: 6px; align-items: center; }
  .quick > * { flex: none; }
  .quick button { padding: 4px 10px; font-size: 12px; }
  #hero .slider, #hero .seg { padding: 2px 8px; gap: 6px; font-size: 10px; min-height: 30px; box-sizing: border-box; }
  .quick select, .coreskill select { field-sizing: content; min-width: 6em; max-width: 38ch; padding: 3px 6px; font-size: 12px; }
  .coreskill { padding: 2px 4px 2px 10px; }
  .savechip { padding: 3px 10px; font-size: 11px; }

  #arenas { height: 34px; padding: 0 10px; }
  #app { grid-template-rows: auto auto 34px minmax(0, 1fr); }
}
/* below ~1180 px of CSS width (a 1280 px window at 125-150 %): one full-width row each, controls flow on as many lines as needed */
@media (min-width: 761px) and (max-width: 1180px) {
  #hero { grid-template-columns: minmax(0, 1fr); grid-template-areas: "kpis" "quick" "core"; }
  #hero > .kpis { align-self: start; grid-template-columns: repeat(4, minmax(0, 1fr)); grid-auto-rows: auto; }
  .kpi small { font-size: 10px; }
}

/* Screen Control: Minecraft's Raw Input is on (options.txt rawMouseInput:true) */
.screen-warn { margin: 0 0 10px; padding: 8px 12px; border: 1px solid var(--amber, #f59e0b); border-radius: 8px; background: rgba(245, 158, 11, .12);
  color: #fde68a; font-size: 13px; line-height: 1.4; }
.screen-warn b { color: #fff; }

/* Brains: external backup vault row */
.vault { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin: 10px 0 4px; padding: 8px 10px; border: 1px dashed var(--line); border-radius: 8px; }
.vault .meta { flex: 1 1 200px; min-width: 0; overflow-wrap: anywhere; font-size: 12px; opacity: 0.85; }
/* Brains > Shared Brains (exports/): portable exports and folders received from friends */
.share-box { border-style: solid; }
.share-box > b { font-size: 12.5px; }
.share-box #export-list { flex: 1 1 100%; margin: 2px 0 0; }

/* Dark, slim scrollbars everywhere (arena strip, drawer, panels, dialogs): no bright white system scrollbar on Windows */
:root { color-scheme: dark; }
* { scrollbar-width: thin; scrollbar-color: #2a3a55 transparent; }
::-webkit-scrollbar { width: 8px; height: 6px; background: transparent; }
::-webkit-scrollbar-track, ::-webkit-scrollbar-corner { background: transparent; }
::-webkit-scrollbar-thumb { background: #22304a; border-radius: 999px; border: 1px solid transparent; background-clip: padding-box; }
::-webkit-scrollbar-thumb:hover { background: #33496d; background-clip: padding-box; }
#arenas::-webkit-scrollbar { height: 4px; }
#arenas::-webkit-scrollbar-thumb { background: #1f2c44; }
#arenas:hover::-webkit-scrollbar-thumb { background: #2f4262; }
#arenas .none { color: var(--dim); font-size: 12px; white-space: nowrap; }

/* idle: the top-bar mode switch is where a mode is picked; a soft glow points at it until something runs */
body.idle #mode-go { box-shadow: 0 0 0 1px rgba(56, 214, 240, .35), 0 0 18px rgba(56, 214, 240, .16); }
body.idle #mode-go button:not(:disabled) { color: var(--text); }

/* brain status shortcut (the save chip): a click opens Control Hub > Brains */
button.savechip { cursor: pointer; font-weight: 500; line-height: 1.3; text-align: left; }
button.savechip:hover:not(:disabled) { border-color: var(--cyan); background: var(--panel2); }
button.savechip::after { content: "\203A"; flex: none; margin-left: 2px; color: var(--dim); font-size: 15px; line-height: 1; transition: color var(--ease), transform var(--ease); }
button.savechip:hover::after { color: var(--cyan); transform: translateX(2px); }

/* 1v1 Match setup view: Red vs Blue cards, server target, team size and kit chips, one big Start */
.screen-head .tag { display: inline-block; vertical-align: middle; margin-left: 8px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--line2);
  color: var(--dim); font-size: 11px; font-weight: 650; letter-spacing: .06em; text-transform: uppercase; }
.panel-sub { flex: 1 1 320px; min-width: 0; margin: 0; color: var(--dim); font-size: 12.5px; }
body.spectator #match-panel > .view-only { display: block; }
.match-form { display: grid; gap: 14px; max-width: 1080px; width: 100%; margin: 0 auto; }
.versus { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr); align-items: stretch; gap: 12px; }
.versus .side { display: flex; flex-direction: column; gap: 6px; min-width: 0; padding: 14px 16px 12px; border-radius: 14px; border: 1px solid var(--line2);
  background: linear-gradient(180deg, var(--panel2), var(--panel)); box-shadow: var(--shadow); }
.versus .side.red { border-top: 3px solid var(--red); background: linear-gradient(180deg, rgba(255, 84, 104, .10), var(--panel) 70%); }
.versus .side.blue { border-top: 3px solid var(--blue); background: linear-gradient(180deg, rgba(56, 189, 248, .10), var(--panel) 70%); }
.side-tag { font-size: 11px; font-weight: 800; letter-spacing: .14em; text-transform: uppercase; }
.side.red .side-tag { color: #ff8796; }
.side.blue .side-tag { color: #7dd3fc; }
.side-name { color: #fff; font-size: 15px; font-weight: 700; }
.versus select { width: 100%; font-size: 14px; padding: 9px 10px; }
.side-meta { color: var(--dim); font-size: 11.5px; min-height: 1.3em; overflow-wrap: anywhere; }
.vs { align-self: center; display: grid; place-items: center; width: 52px; height: 52px; border-radius: 50%; border: 1px solid var(--line2);
  background: #060a12; color: #fff; font-weight: 900; letter-spacing: .08em; box-shadow: 0 0 22px rgba(56, 214, 240, .12); }
.match-grid { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: 12px; align-items: start; }
.match-side { display: grid; gap: 12px; min-width: 0; }
.choice { margin: 0; min-width: 0; padding: 10px 12px 12px; border: 1px solid var(--line); border-radius: 12px; background: var(--panel); }
.choice legend { padding: 0 6px; color: var(--dim); font-size: 11px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; }
.choice .opt { display: flex; gap: 10px; align-items: flex-start; margin: 6px 0 0; padding: 9px 11px; border: 1px solid var(--line2); border-radius: 10px;
  background: #070b14; cursor: pointer; transition: border-color var(--ease), background var(--ease); }
.choice .opt:hover { border-color: #3a4c6a; }
.choice .opt:has(input:checked) { border-color: var(--cyan); background: rgba(56, 214, 240, .07); box-shadow: 0 0 0 1px var(--cyan) inset; }
.choice .opt input { margin: 3px 0 0; accent-color: var(--cyan); flex: none; }
.choice .opt b { display: block; color: #fff; font-size: 13px; }
.choice .opt small { display: block; color: var(--dim); font-size: 11.5px; margin-top: 2px; }
.choice.chips { display: flex; flex-wrap: wrap; gap: 6px; }
.chip { position: relative; cursor: pointer; }
.chip input { position: absolute; opacity: 0; inset: 0; margin: 0; cursor: pointer; }
.chip span { display: inline-block; padding: 7px 14px; border: 1px solid var(--line2); border-radius: 999px; background: #070b14; color: var(--text);
  font-weight: 600; font-size: 12.5px; white-space: nowrap; transition: border-color var(--ease), background var(--ease), color var(--ease); }
.chip:hover span { border-color: #3a4c6a; }
.chip input:checked + span { border-color: var(--cyan); background: var(--cyan); color: #03121a; }
.chip input:focus-visible + span { outline: 2px solid var(--cyan); outline-offset: 2px; }
.pair { display: grid; grid-template-columns: minmax(0, 1fr) 96px; gap: 8px; }
.pair[hidden] { display: none; }
.pair label.field { margin: 0; }
#match-server { grid-template-columns: minmax(0, 1fr) 84px auto; align-items: end; }
#match-server button.mini { margin: 0 0 1px; padding: 6px 10px; font-size: 11px; }
.pair input { width: 100%; }
.match-actions { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
.match-actions .giant { flex: 1 1 260px; }
.match-actions .ghost { flex: none; padding: 12px 18px; }
#match-status { text-align: center; }
/* 1v1 Match: Copy 127.0.0.1:25565, the join line and the Server Bot block (Bot Takeover [F7], Auto-Hunt, Auto-Re-Match, login) */
.opt-row { display: flex; align-items: stretch; gap: 6px; margin: 6px 0 0; }
.opt-row .opt { flex: 1 1 auto; min-width: 0; margin: 0; }
.addr-copy { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; flex: none; padding: 6px 8px;
  border: 1px solid var(--line2); border-radius: 10px; background: #070b14; }
.addr-copy code, .match-join b { font: 11.5px var(--mono); color: #cfe9ff; white-space: nowrap; }
.addr-copy button.mini, .match-join button.mini { margin: 0; padding: 3px 10px; font-size: 11px; }
button.mini.done { border-color: var(--green, #2ed573); color: var(--green, #2ed573); }
.match-bot { display: grid; gap: 8px; }
.match-bot[hidden] { display: none; }
.match-bot legend small { margin-left: 6px; color: var(--dim); font-weight: 500; letter-spacing: 0; text-transform: none; }
.match-bot.inert .mb-row { opacity: .55; }
.mb-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px 14px; min-width: 0; }
.mb-row label.field { margin: 0; display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dim); }
.mb-row input[name="username"] { width: 9.5em; }
.mb-row .check { display: inline-flex; align-items: center; gap: 6px; margin: 0; font-size: 12.5px; white-space: nowrap; }
.drive-seg { display: inline-flex; border: 1px solid var(--line2); border-radius: 999px; overflow: hidden; background: #070b14; flex: none; }
.drive-opt { position: relative; cursor: pointer; }
.drive-opt input { position: absolute; opacity: 0; inset: 0; margin: 0; cursor: pointer; }
.drive-opt span { display: inline-block; padding: 6px 12px; font-size: 12px; font-weight: 700; color: var(--text); white-space: nowrap; }
.drive-opt input:checked + span { background: var(--cyan); color: #03121a; }
.drive-opt input:disabled + span { opacity: .45; cursor: not-allowed; }
.drive-opt input:focus-visible + span { outline: 2px solid var(--cyan); outline-offset: -2px; }
.mb-live { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.mb-live[hidden] { display: none; }
.match-join { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 8px; margin: 0; padding: 9px 12px; border-radius: 10px;
  border: 1px solid rgba(46, 213, 115, .45); background: rgba(46, 213, 115, .08); text-align: center; }
.match-join[hidden] { display: none; }
.match-join b { white-space: normal; overflow-wrap: anywhere; color: #d8ffe8; font-size: 13px; }
@media (max-width: 900px) {
  .match-grid { grid-template-columns: minmax(0, 1fr); }
  .versus { grid-template-columns: minmax(0, 1fr); }
  .vs { justify-self: center; width: 40px; height: 40px; font-size: 12px; }
}

/* Tuning: "Best Optimization (Recommended)" card at the top, active out of the box */
.best-opt { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; margin: 8px 0 12px; padding: 12px 14px; border-radius: 12px;
  border: 1px solid rgba(52, 211, 153, .45); background: linear-gradient(135deg, rgba(52, 211, 153, .12), rgba(56, 214, 240, .05) 60%, var(--panel2)); box-shadow: var(--shadow); }
.best-opt[data-state="custom"] { border-color: rgba(251, 191, 36, .5); background: linear-gradient(135deg, rgba(251, 191, 36, .10), rgba(56, 214, 240, .04) 60%, var(--panel2)); }
.best-title { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
.best-title b { color: #fff; font-size: 15px; letter-spacing: .01em; }
.best-title .rec { padding: 1px 8px; border-radius: 999px; background: var(--cyan); color: #03121a; font-size: 10.5px; font-weight: 800; letter-spacing: .06em; text-transform: uppercase; }
.best-badge { margin-left: auto; padding: 1px 9px; border-radius: 999px; border: 1px solid rgba(52, 211, 153, .6); color: #b6f3d9; font-size: 11px; font-weight: 700; }
.best-opt[data-state="custom"] .best-badge { border-color: rgba(251, 191, 36, .6); color: #fde68a; }
.best-copy p { margin: 6px 0 4px; color: var(--text); font-size: 12.5px; }
.best-state { display: block; color: var(--dim); font-size: 11.5px; }
#btn-best { width: 100%; padding: 9px 12px; font-size: 13px; }
#btn-best:disabled { opacity: 1; cursor: default; background: transparent; color: #b6f3d9; border-color: rgba(52, 211, 153, .5); box-shadow: none; }
.tune-row { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 6px 0 0; }
.tune-label { flex: 0 0 100%; color: var(--dim); font-size: 11px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; }
.tune-row .buttons { margin: 0; flex: 1 1 200px; }
.tune-row .buttons button { padding: 5px 10px; font-size: 12px; }
#rewards legend small, #combat legend small { color: var(--dim); font-weight: 400; margin-left: 6px; }
#rewards legend small { padding: 0 6px; border-radius: 999px; border: 1px solid var(--line2); font-size: 10.5px; }
.grp-about { margin: -2px 0 6px; color: var(--dim); font-size: 11.5px; line-height: 1.35; }
.tune-row .buttons button.on { background: rgba(56, 214, 240, .12); }
/* 8-Brain Round-Robin Tournament Bracket (Brains) */
.tourney { margin: 10px 0 4px; padding: 10px 12px; border: 1px solid var(--line2); border-radius: 10px; background: var(--panel2); }
.tourney .hint { margin: 6px 0; }
.tourney-pick { display: flex; flex-wrap: wrap; gap: 4px 6px; max-height: 150px; overflow-y: auto; }
.tourney-pick label { display: inline-flex; align-items: center; gap: 4px; padding: 3px 8px; border: 1px solid var(--line2); border-radius: 999px; font-size: 11.5px; cursor: pointer; }
.tourney-pick label.on { border-color: var(--cyan); background: rgba(56, 214, 240, .1); }
.tourney-pick label small { color: var(--dim); }
.tourney-go { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 10px; margin-top: 8px; font-size: 12px; }
.tourney-go input { width: 54px; margin-left: 4px; }
.tourney-board { margin-top: 8px; overflow-x: auto; }
.tourney-board td.champ b { color: #fbbf24; }
.champ-badge { display: inline-block; margin-left: 4px; padding: 0 6px; border-radius: 999px; background: linear-gradient(135deg, #fde68a, #fbbf24); color: #03121a; font: 700 10px var(--mono); }
/* 50-Match Pro Gauntlet scorecard (Brains + Telemetry) */
.gauntlet { margin: 10px 0 4px; padding: 10px 12px; border: 1px solid var(--line2); border-radius: 10px; background: var(--panel2); }
.g-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 10px; }
.g-head b { color: #fff; font-size: 13.5px; }
.g-head .meta { font-size: 11.5px; color: var(--dim); }
.g-head .btn-gauntlet { padding: 6px 12px; font-size: 12px; }
.g-body { margin-top: 8px; }
.g-body .hint { margin: 0; }
.g-top { display: flex; align-items: center; gap: 12px; margin-bottom: 8px; font-size: 12.5px; }
.g-top small { color: var(--dim); overflow-wrap: anywhere; }
.g-tier { flex: none; display: grid; place-items: center; width: 46px; height: 46px; border-radius: 12px; font: 800 20px var(--mono); color: #03121a; }
.g-tier.tsp { background: linear-gradient(135deg, #fde68a, #f472b6); } .g-tier.ts { background: #fbbf24; } .g-tier.ta { background: var(--green); }
.g-tier.tb { background: var(--cyan); } .g-tier.tc { background: #a5b4fc; } .g-tier.td { background: #fb923c; } .g-tier.tf { background: var(--red); color: #fff; }
.g-run { font-size: 12px; margin-bottom: 6px; }
.g-bar { height: 6px; border-radius: 999px; background: var(--line); overflow: hidden; margin-bottom: 8px; }
.g-bar i { display: block; height: 100%; background: var(--cyan); transition: width .4s; }
.g-arch { margin-bottom: 8px; }
.g-kpi dd.pos { color: var(--green); } .g-kpi dd.neg { color: var(--red); }
/* Access indicator in the top bar (desktop + phone): Local host / Host (LAN) / Host PIN / Spectator */
button.pill.access { display: inline-block; text-align: left; font: inherit; color: inherit; cursor: pointer; text-transform: none; letter-spacing: 0; box-shadow: none; }
button.pill.access b { font-size: 12px; }
#pill-access[data-role="local"] b { color: var(--green); }
#pill-access[data-role="lan"] b { color: var(--cyan); }
#pill-access[data-role="pin"] b { color: var(--amber); }
#pill-access[data-role="spectator"] b { color: var(--dim); }

/* Bottom safe area: bottom-right buttons, the drawer's sticky Save bar and modals keep >= 56 px above the bottom edge
   (Windows taskbar, phone browser bars, the Share Online tunnel page) */
:root { --safe-bottom: max(56px, calc(env(safe-area-inset-bottom, 0px) + 16px)); }
#drawer { padding-bottom: var(--safe-bottom); }
.drawer-body .buttons.sticky { bottom: 0; }
.modal { padding-bottom: var(--safe-bottom); }
.modal-box { max-height: calc(100vh - 16px - var(--safe-bottom)); max-height: calc(100dvh - 16px - var(--safe-bottom)); }
#confirm-dialog, #pin-dialog { max-height: calc(100dvh - 2 * var(--safe-bottom)); }

/* Brains: Compare Brains */
.brain-tools { margin: 0 0 6px; }
.cmp-pick { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.cmp-pick select { width: 100%; }
#cmp-radar { display: block; width: 100%; height: 260px; margin: 6px 0 10px; }
.cmp th.a, .sw.a { color: #ff4757; } .cmp th.b, .sw.b { color: #38bdf8; }
.cmp td { overflow-wrap: anywhere; }
.cmp-h { margin: 14px 0 4px; font-size: 13px; letter-spacing: .04em; text-transform: uppercase; color: var(--muted, #94a3b8); }
.cmp-tuning td.k { font-family: ui-monospace, Consolas, monospace; font-size: 11.5px; }
.cmp-tuning td.diff-hi { color: #fbbf24; font-weight: 600; }
.cmp-tuning tr.none td { color: var(--muted, #94a3b8); font-style: italic; }
#brain-new { flex-wrap: wrap; gap: 6px; }
#screen-rawinput-fix { margin: 6px 6px 0 0; }
.sw { display: inline-block; width: 10px; height: 10px; border-radius: 3px; margin: 0 4px 0 6px; vertical-align: -1px; background: currentColor; }
.sw.win { color: #34d399; } .sw.hit { color: #22d3ee; } .sw.early { color: #fb923c; }
.chart-h .legend { font-size: 11px; }

/* Coach & Replays tab */
.coach { margin-bottom: 6px; }
.coach-metrics { display: flex; flex-wrap: wrap; gap: 6px; }
.chip-kpi { display: flex; flex-direction: column; min-width: 74px; padding: 4px 8px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel2); }
.chip-kpi small { color: var(--dim); font-size: 10px; text-transform: uppercase; letter-spacing: .04em; }
.chip-kpi b { font: 700 13px var(--mono); color: #fff; }
.coach-findings { list-style: none; margin: 8px 0 0; padding: 0; display: grid; gap: 6px; }
.coach-findings li { display: grid; gap: 4px; padding: 8px 10px; border: 1px solid var(--line); border-left-width: 3px; border-radius: 8px; background: var(--panel2); }
.coach-findings li b { color: #fff; font-size: 13px; }
.coach-findings li .meta { font-size: 12px; color: var(--text); opacity: .85; }
.coach-findings li button { justify-self: start; padding: 5px 10px; font-size: 12px; white-space: normal; text-align: left; }
.coach-findings li.sev-high { border-left-color: var(--red); }
.coach-findings li.sev-medium { border-left-color: var(--amber); }
.coach-findings li.ok { border-left-color: var(--green); }
.replay .rp-pick { display: flex; gap: 6px; margin-bottom: 6px; }
.replay .rp-pick select { flex: 1; min-width: 0; }
#replay-canvas { display: block; width: 100%; height: 300px; background: #070b14; border: 1px solid var(--line); border-radius: 8px; touch-action: pan-y; }
#rp-scrub { width: 100%; margin: 6px 0 2px; accent-color: var(--cyan); }
.rp-track { position: relative; }
.arena-geo { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 8px; }
.arena-geo input[type=number] { width: 72px; }
.rp-marks { position: absolute; left: 8px; right: 8px; top: 0; height: 6px; pointer-events: none; }
.rp-mark { position: absolute; top: -2px; width: 10px; height: 10px; margin-left: -5px; padding: 0; border: 1px solid #0b1020; border-radius: 50%; cursor: pointer; pointer-events: auto; }
.rp-mark.combo, .rp-chip.combo i { background: #fbbf24; }
.rp-mark.crit_finish, .rp-chip.crit_finish i { background: #f472b6; }
.rp-mark.shield_break, .rp-chip.shield_break i { background: #a78bfa; }
.rp-hl { display: flex; flex-wrap: wrap; gap: 4px; margin: 2px 0 6px; }
.rp-hl:empty { display: none; }
.rp-chip { display: inline-flex; align-items: center; gap: 5px; padding: 2px 8px; font-size: 11px; border-radius: 999px; }
.rp-chip i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; }
.rp-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.rp-controls button { padding: 5px 10px; font-size: 12px; }
.rp-speed { display: inline-flex; gap: 2px; }
.rp-speed button { padding: 4px 7px; font: 11px var(--mono); }
.rp-speed button.on { background: rgba(56, 214, 240, .14); border-color: var(--cyan); color: #fff; }
.rp-controls .meta { margin-left: auto; font: 11px var(--mono); color: var(--dim); }
.rp-hud { display: grid; gap: 6px; margin-top: 8px; }
.rp-fighter { display: grid; grid-template-columns: minmax(0, 1fr) 90px 34px; grid-template-rows: auto auto; align-items: center; gap: 3px 6px;
  padding: 6px 8px; border: 1px solid var(--line); border-left: 3px solid #ff4757; border-radius: 8px; background: var(--panel2); font-size: 12px; }
.rp-fighter.b { border-left-color: #38bdf8; }
.rp-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #fff; }
.rp-bars .bar { height: 6px; border-radius: 999px; background: var(--line); overflow: hidden; }
.rp-bars .bar i { display: block; height: 100%; background: var(--green); }
.rp-bars .cd { height: 2px; margin-top: 2px; background: var(--cyan); border-radius: 999px; }
.rp-fighter .num { font: 11px var(--mono); text-align: right; }
.rp-keys { grid-column: 1 / -1; display: grid; grid-template-columns: repeat(8, minmax(0, 1fr)); gap: 3px; }
.rp-keys span { padding: 2px 0; border: 1px solid var(--line); border-radius: 4px; font: 9px var(--mono); text-align: center; color: var(--dim); }
.rp-keys span.on { background: var(--cyan); border-color: var(--cyan); color: #03121a; font-weight: 700; }
/* ---- "?" help on every Tuning slider (one shared popover, position: fixed, clamped inside the viewport by app.js) ---- */
.help-q { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 24px; height: 24px; min-width: 24px; min-height: 24px;
  margin-left: 6px; padding: 0; border: 1px solid var(--line); border-radius: 50%; background: var(--panel2); color: var(--cyan);
  font: 700 12px/1 var(--mono); vertical-align: middle; cursor: help; }
.help-q:hover, .help-q:focus-visible, .help-q[aria-expanded="true"] { border-color: var(--cyan); background: rgba(56, 214, 240, .14); color: #fff; outline: none; }
.help-pop { position: fixed; z-index: var(--z-modal); max-width: 320px; padding: 10px 12px; border: 1px solid rgba(56, 214, 240, .45); border-radius: 10px;
  background: #0b1220; color: var(--text); font-size: 12px; line-height: 1.4; box-shadow: 0 10px 30px rgba(0, 0, 0, .55); pointer-events: none; }
.help-pop.pinned { pointer-events: auto; }
.help-pop .hp-title { display: block; margin-bottom: 6px; color: #fff; font-size: 12.5px; }
.help-pop p { margin: 4px 0 0; }
.help-pop p span { display: block; color: var(--dim); font-size: 10.5px; font-weight: 700; letter-spacing: .05em; text-transform: uppercase; }
.help-pop p.rec span { color: var(--green); }
.help-pop p.low span, .help-pop p.high span { color: var(--amber); }
/* ---- Category Reward Freeze Switches + Relentless Rush ---- */
.reward-cats { display: flex; flex-wrap: wrap; gap: 6px; }
.cat-switch { display: inline-flex; align-items: center; gap: 6px; min-height: 30px; padding: 4px 10px; border: 1px solid var(--line); border-radius: 999px;
  background: var(--panel2); font-size: 12px; cursor: pointer; }
.cat-switch input { width: 16px; height: 16px; margin: 0; accent-color: var(--green); }
.cat-switch small { color: var(--dim); font: 10.5px var(--mono); }
.cat-switch.off { border-color: rgba(251, 191, 36, .55); background: rgba(251, 191, 36, .08); }
.cat-switch.off span { color: #fde68a; text-decoration: line-through; }
.poison-warn { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin: 6px 0 8px; padding: 6px 10px; border: 1px solid var(--amber); border-radius: 8px; background: rgba(251, 191, 36, .12); color: #fde68a; font-size: 12px; min-width: 0; }
.poison-warn[hidden] { display: none; }
.poison-warn > span { flex: 1 1 220px; min-width: 0; overflow-wrap: anywhere; }
.poison-warn small { display: block; color: #fcd34d; opacity: .85; }
.poison-warn button { flex: 0 0 auto; padding: 4px 10px; font-size: 12px; }
.cat-warning { margin: 6px 0 8px; padding: 8px 12px; border: 1px solid var(--amber); border-radius: 8px; background: rgba(251, 191, 36, .12); color: #fde68a; font-size: 12px; }
.rw.frozen { opacity: .5; }
.rw.frozen span::after { content: " (frozen)"; color: var(--amber); font-size: 10.5px; }
.rush-opt .best-title .rec { background: var(--red); color: #fff; }
.rw > span, .cb > span { display: inline-flex; align-items: center; flex-wrap: wrap; }
@media (max-width: 760px) {
  #replay-canvas { height: 240px; }
  .cmp-pick { grid-template-columns: minmax(0, 1fr); }
  .rp-keys span { font-size: 8px; }
}

/* ---- Auto-Compact Mobile / Tight-Screen Mode (<= 768 px): the top bar wraps, the KPI cards (Elo, Hit %, Steps/s, Active Arenas)
   form a tight 2 x 2 grid, Speed / Arenas / Stage wrap inside 100 % of the viewport, nothing scrolls sideways. Desktop untouched. ---- */
/* ---- Rewards Studio: 5 collapsible accordion category cards, search + Show Modified Only --------------------------- */
.rs-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin: 10px 0 6px; }
.rs-tools input[type="search"] { flex: 1 1 180px; min-width: 0; padding: 5px 8px; font-size: 12px; }
.rs-only { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; color: var(--text); cursor: pointer; white-space: nowrap; }
.rs-only input { margin: 0; accent-color: var(--cyan); }
.rs-count { margin-left: auto; font: 11px var(--mono); color: var(--dim); white-space: nowrap; }
.rs-cards { display: flex; flex-direction: column; gap: 6px; }
.rs-cat { border: 1px solid var(--line2, var(--line)); border-radius: 9px; background: var(--panel2); min-width: 0; }
.rs-cat > summary { display: flex; align-items: center; gap: 8px; padding: 7px 10px; cursor: pointer; list-style: none; user-select: none; }
.rs-cat > summary::-webkit-details-marker { display: none; }
.rs-cat > summary::before { content: ""; flex: none; width: 6px; height: 6px; border-right: 2px solid var(--dim); border-bottom: 2px solid var(--dim);
  transform: rotate(-45deg); transition: transform var(--ease, 140ms); margin-right: 2px; }
.rs-cat[open] > summary::before { transform: rotate(45deg); }
.rs-cat > summary:focus-visible { outline: 2px solid var(--cyan); outline-offset: -2px; border-radius: 9px; }
.rs-title { font-weight: 700; color: #fff; font-size: 12.5px; }
.rs-info { color: var(--dim); font-size: 11px; }
.rs-state { margin-left: auto; padding: 0 7px; border-radius: 999px; font: 10px var(--mono); text-transform: uppercase; letter-spacing: .06em; }
.rs-state.on { color: var(--green); background: rgba(52, 211, 153, .12); }
.rs-state.off { color: var(--amber); background: rgba(251, 191, 36, .14); }
.rs-cat.frozen > summary .rs-title { color: var(--amber); }
.rs-body { padding: 0 10px 8px; min-width: 0; }
.rs-body .grp-about { margin: 0 0 4px; }
.rs-sub { margin: 8px 0 2px; font-size: 10.5px; color: var(--dim); text-transform: uppercase; letter-spacing: .08em; font-weight: 600; }
.rs-body > .modified > span::after { content: ""; display: inline-block; width: 6px; height: 6px; margin-left: 6px; border-radius: 50%; background: var(--cyan);
  vertical-align: middle; }
.rs-body > .rs-hl { outline: 2px solid var(--amber); outline-offset: 2px; border-radius: 6px; background: rgba(251, 191, 36, .10); animation: rs-pulse 1.2s ease-in-out 3; }
@keyframes rs-pulse { 50% { background: rgba(251, 191, 36, .28); } }
.rs-empty { margin: 6px 0; }

/* ---- Visual AI Smart Suggestion Advisor ------------------------------------------------------------------------- */
.advisor { max-width: 520px; }
.adv-kicker { margin: 0 0 4px; text-align: center; font: 11px var(--mono); color: var(--cyan); text-transform: uppercase; letter-spacing: .1em; }
.adv-sev { padding: 0 6px; border-radius: 999px; background: rgba(56, 214, 240, .12); }
.adv-sev[data-sev="high"] { color: var(--red); background: rgba(255, 84, 104, .14); }
.adv-sev[data-sev="medium"] { color: var(--amber); background: rgba(251, 191, 36, .14); }
.adv-nav { color: var(--dim); }
.adv-sentence { margin: 0 0 10px; text-align: center; font-size: 13.5px; line-height: 1.45; color: var(--text); }
.adv-graphic { display: flex; justify-content: center; margin: 0 0 8px; }
.adv-svg { width: 100%; max-width: 340px; height: auto; }
.adv-svg .adv-t { fill: var(--text); font: 600 11px var(--mono); }
.adv-svg .adv-v { fill: #fff; font: 700 12px var(--mono); }
.adv-svg .adv-l { fill: var(--dim); font: 10px var(--mono); }
.adv-svg .adv-axis { stroke: var(--line2, var(--line)); stroke-width: 1; }
.adv-svg .adv-before { fill: #64748b; }
.adv-svg .adv-after.good { fill: var(--green); }
.adv-svg .adv-after.bad { fill: var(--red); }
.adv-svg .adv-arrow { fill: none; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
.adv-svg .adv-arrow.good { stroke: var(--green); }
.adv-svg .adv-arrow.bad { stroke: var(--red); }
.adv-diffs { margin: 4px 0 8px; }
.adv-diffs th:first-child, .adv-diffs td.adv-k { text-align: left; }
.adv-diffs td { padding: 3px 4px; text-align: right; border-top: 1px solid var(--line); }
.adv-diffs td.adv-k { font: 12px/1.35 Inter, "Segoe UI Variable", "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, sans-serif; color: var(--text); }
.adv-diffs td.adv-cur { color: var(--dim); text-decoration: line-through; text-decoration-color: rgba(122, 138, 163, .6); }
.adv-diffs td.adv-to { color: var(--dim); text-align: center; width: 18px; }
.adv-diffs td.adv-new { color: var(--cyan); font-weight: 700; }
.adv-actions { justify-content: center; flex-wrap: wrap; }
.adv-auto { display: flex; justify-content: center; align-items: center; gap: 6px; margin-top: 6px; font-size: 11.5px; color: var(--dim); cursor: pointer; }
.adv-auto input { margin: 0; accent-color: var(--cyan); }

/* ---- Skills tab + Skill Selector Modal ----------------------------------------------------------------------- */
.skill-tools { margin: 6px 0; }
.skill-pick { display: flex; flex-direction: column; gap: 6px; }
.sk-pick { display: flex; flex-direction: column; align-items: flex-start; gap: 2px; width: 100%; padding: 9px 12px; text-align: left; text-transform: none;
  letter-spacing: 0; border-radius: 9px; }
.sk-pick b { color: #fff; font-size: 13px; }
.sk-pick small { color: var(--dim); font-size: 11px; white-space: normal; }
.sk-pick:hover, .sk-pick:focus-visible { border-color: var(--cyan); }
.sk-pick.sk-new { border-style: dashed; }
.sk-pick.sk-new b { color: var(--cyan); }
.skill-form .field { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.skill-form textarea { width: 100%; box-sizing: border-box; resize: vertical; font: inherit; font-size: 12px; }
.sk-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-bottom: 8px; }
.sk-set { border: 1px solid var(--line); border-radius: 8px; margin: 8px 0; padding: 4px 8px 8px; min-width: 0; }
.sk-set legend { color: var(--dim); font-size: 11px; padding: 0 4px; }
.sk-checks { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 3px 10px; max-height: 180px; overflow-y: auto; }
.sk-check { display: flex; align-items: center; gap: 5px; font-size: 11.5px; min-width: 0; cursor: pointer; }
.sk-check span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.sk-check input { margin: 0; accent-color: var(--cyan); }
.sk-actions { justify-content: flex-end; }

/* ---- Standalone Server Bot: Bot Spectator View (radar, players, chat, server GUI) -------------------------------- */
.tk-auto { display: grid; gap: 4px; margin: 6px 0; }
.tk-auto-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 14px; }
.tk-spec { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.2fr) minmax(0, 1.2fr); gap: 12px; margin-top: 12px; }
.tk-spec-card { min-width: 0; padding: 8px 10px; border: 1px solid var(--line2, var(--line)); border-radius: 10px; background: var(--panel2); }
.tk-spec-card h4 { margin: 0 0 6px; font-size: 12px; color: #fff; display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
#tk-radar { display: block; width: 100%; max-width: 220px; aspect-ratio: 1; margin: 0 auto; border-radius: 50%; background: radial-gradient(circle, rgba(56, 214, 240, .06), transparent 70%); }
.tk-players { list-style: none; margin: 6px 0 0; padding: 0; font: 11px var(--mono); }
.tk-players li { display: flex; justify-content: space-between; gap: 6px; padding: 1px 0; }
.tk-players li b { color: var(--red); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tk-players li.bot b { color: var(--dim); }
.tk-chatlog { list-style: none; margin: 0; padding: 0; height: 236px; overflow-y: auto; font: 11px/1.45 var(--mono); }
.tk-chatlog li { overflow-wrap: anywhere; }
.tk-chatlog li.out { color: var(--cyan); }
.tk-chatlog li.sys { color: var(--amber); }
.tk-gui { display: grid; grid-template-columns: repeat(9, minmax(0, 1fr)); gap: 3px; }
.tk-cell { position: relative; min-width: 0; height: 34px; padding: 1px; font: 9px/1.1 var(--mono); text-transform: none; letter-spacing: 0; overflow: hidden; border-radius: 5px; }
.tk-cell.empty { opacity: .45; }
.tk-cell small { position: absolute; right: 2px; bottom: 1px; font-size: 9px; color: #fff; }
@media (max-width: 900px) { .tk-spec { grid-template-columns: minmax(0, 1fr); } }

/* Bot Eye View: Camera Orbit | 1st-Person POV | Split PiP, the "What the AI sees" reticle and the live feature strip */
.pov-switch { display: inline-flex; flex-wrap: nowrap; align-items: center; gap: 4px; padding-left: 8px; border-left: 1px solid var(--line); }
.pov-switch .pov-label { color: var(--dim); font-size: 11px; margin-right: 2px; }
.pov-switch button { padding: 3px 9px; font-size: 11.5px; }
.pov-switch button.on { background: rgba(34, 211, 238, .16); border-color: var(--cyan); color: var(--cyan); }
.pov-eyes { display: inline-flex; gap: 0; padding-left: 8px; border-left: 1px solid var(--line); }
.pov-eyes button { padding: 3px 9px; font-size: 11.5px; }
.pov-eyes[hidden], #pov-frame[hidden] { display: none; }
.pov-eyes button:first-child { border-radius: 6px 0 0 6px; }
.pov-eyes button:last-child { border-radius: 0 6px 6px 0; margin-left: -1px; }
.pov-eyes button[data-pov-eye="red"].on { border-color: var(--red); color: var(--red); background: rgba(255, 71, 87, .14); }
.pov-eyes button[data-pov-eye="blue"].on { border-color: var(--blue); color: var(--blue); background: rgba(56, 189, 248, .14); }
.team[data-eye] { cursor: pointer; pointer-events: auto; }
.team[data-eye]:hover, .team[data-eye]:focus-visible { border-color: var(--cyan); outline: none; }
.team.eye { border-color: var(--cyan); box-shadow: 0 0 0 1px rgba(34, 211, 238, .45) inset; }
.hp.eye .name::before { content: "\25C9 "; color: var(--cyan); }
#pov-frame { position: absolute; z-index: calc(var(--z-hud) + 1); display: flex; flex-direction: column; pointer-events: none; box-sizing: border-box; }
#pov-frame.pov { inset: 0; }
#pov-frame.pov #pov-view { position: absolute; inset: 0; }
#pov-frame.pip { top: var(--pov-top, 48px); right: 10px; width: clamp(170px, 46%, 420px); background: rgba(9, 13, 22, .55);
  border: 1px solid var(--cyan); border-radius: 8px; overflow: hidden; }
#stage-area:has(#drawer:not(.closed)) #pov-frame.pip { right: 392px; }
#pov-frame.pip #pov-view { position: relative; width: 100%; aspect-ratio: 16 / 10; }
#pov-hud { position: absolute; inset: 0; width: 100%; height: 100%; overflow: hidden; }
#pov-hud .povh { stroke: #ff4757; transition: stroke .08s linear; }
#pov-hud .povh.dim { opacity: .55; }
#pov-frame[data-reticle="green"] #pov-hud .povh { stroke: #2ed573; }
#pov-frame[data-reticle="amber"] #pov-hud .povh { stroke: #ffb020; }
#pov-frame[data-reticle="red"] #pov-hud .povh { stroke: #ff4757; }
#pov-vignette { position: absolute; inset: 0; opacity: 0; pointer-events: none;
  background: radial-gradient(ellipse at center, rgba(255, 0, 20, 0) 45%, rgba(255, 20, 40, .55) 85%, rgba(200, 0, 20, .85) 100%); }
.pov-eyename { position: absolute; left: 8px; bottom: 6px; font: 700 11px var(--mono); color: var(--cyan); text-shadow: 0 0 4px #000; }
.pov-strip { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; padding: 4px 6px; box-sizing: border-box; font: 11px var(--mono); }
#pov-frame.pov .pov-strip { position: absolute; top: var(--pov-top, 48px); left: 10px; max-width: calc(100% - 20px); width: fit-content;
  background: rgba(13, 20, 34, .82); border: 1px solid var(--line); border-radius: 8px; }
#pov-frame.pip .pov-strip { background: rgba(13, 20, 34, .9); border-top: 1px solid var(--line); }
.pov-chips { display: inline-flex; flex-wrap: wrap; gap: 4px; }
.pov-chip { padding: 1px 6px; border: 1px solid var(--line); border-radius: 5px; color: var(--text); white-space: nowrap; }
.pov-chip i { color: var(--dim); font-style: normal; margin-right: 4px; }
.pov-gate { padding: 1px 8px; border-radius: 5px; border: 1px solid var(--line); letter-spacing: .04em; white-space: nowrap; }
.pov-gate[data-tone="ok"] { color: #04140b; background: #2ed573; border-color: #2ed573; }
.pov-gate[data-tone="warn"] { color: #1b1200; background: #ffb020; border-color: #ffb020; }
.pov-gate[data-tone="bad"] { color: #fff; background: #c0283a; border-color: #ff4757; }
.pov-gate[data-tone="idle"] { color: var(--dim); }
body.pov-mode #labels, body.pov-mode #flashes { display: none; }
@media (max-width: 768px) {
  .pov-switch button { padding: 3px 6px; font-size: 11px; }
  #pov-frame.pip { right: 6px; width: clamp(150px, 46%, 200px); }
  #pov-frame.pip .pov-strip { font-size: 9.5px; gap: 2px 3px; padding: 3px 4px; }
  #pov-frame.pip .pov-chip[data-key="yaw"], #pov-frame.pip .pov-chip[data-key="pitch"], #pov-frame.pip .pov-chip[data-key="vel"] { display: none; }
  #pov-frame.pov .pov-strip { left: 6px; max-width: calc(100% - 12px); }
  .pov-chip { padding: 1px 4px; }
}
/* Standalone Server Bot: Radar | 1st-Person Bot Eye View | Both */
.tk-specbar { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 12px; }
.tk-specbar button { padding: 3px 10px; font-size: 11.5px; }
.tk-specbar button.on { background: rgba(34, 211, 238, .16); border-color: var(--cyan); color: var(--cyan); }
.tk-spec .tk-eye-card { grid-column: span 2; }
.tk-spec .tk-eye-card[hidden], .tk-spec .tk-spec-card[hidden] { display: none; }
.tk-eye { position: relative; width: 100%; aspect-ratio: 16 / 10; background: #090d16; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; }
.tk-eye canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; }
#tk-eye-hud { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
#tk-eye-hud .povh { stroke: #ff4757; transition: stroke .08s linear; }
#tk-eye-hud .povh.dim { opacity: .55; }
#tk-eye-card[data-reticle="green"] #tk-eye-hud .povh { stroke: #2ed573; }
#tk-eye-card[data-reticle="amber"] #tk-eye-hud .povh { stroke: #ffb020; }
#tk-eye-card[data-reticle="red"] #tk-eye-hud .povh { stroke: #ff4757; }
.tk-eye-tag { position: absolute; transform: translate(-50%, -100%); pointer-events: none; text-align: center; font: 700 11px var(--mono); color: #fff; text-shadow: 0 0 4px #000; white-space: nowrap; }
.tk-eye-tag[hidden] { display: none; }
.tk-eye-tag i { display: block; width: 64px; height: 6px; margin: 2px auto 0; background: #1e293b; border: 1px solid #000; border-radius: 3px; overflow: hidden; }
.tk-eye-tag u { display: block; height: 100%; background: #2ed573; text-decoration: none; }
.tk-eye-state { margin: 4px 0; min-height: 1.2em; }
.tk-eye-card .pov-strip { padding: 4px 0; }
.eye-hotbar { display: grid; grid-template-columns: repeat(9, minmax(0, 1fr)); gap: 3px; margin-top: 4px; }
.eye-slot { min-width: 0; padding: 3px 2px; border: 1px solid var(--line); border-radius: 5px; background: var(--panel); text-align: center; font: 10px var(--mono); color: var(--dim); overflow: hidden; }
.eye-slot b { display: block; color: #cbd5e1; font-size: 9px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-height: 1.1em; }
.eye-slot.on { border-color: var(--cyan); color: var(--cyan); box-shadow: 0 0 0 1px var(--cyan) inset; }
@media (max-width: 900px) { .tk-spec { grid-template-columns: minmax(0, 1fr); } .tk-spec .tk-eye-card { grid-column: auto; } }
@media (max-width: 768px) {
  html, body { max-width: 100vw; overflow-x: hidden; }
  #app { max-width: 100vw; }
  #topbar { flex-wrap: wrap; height: auto; min-height: 0; row-gap: 4px; padding: 5px 8px; }
  #topbar > *, #topbar .pills, .actions, #mode-go { min-width: 0; max-width: 100%; flex-wrap: wrap; }
  #hero { display: flex; flex-direction: column; flex-wrap: nowrap; align-items: stretch; gap: 6px; padding: 6px 8px; max-height: 44vh;
    overflow-x: hidden; overflow-y: auto; box-sizing: border-box; width: 100%; }
  #hero > .kpis, .kpis { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); grid-auto-rows: auto; gap: 4px 6px; width: 100%; flex: none; }
  .kpi { min-width: 0; padding: 3px 8px; }
  .kpi b { font-size: 16px; }
  .kpi small { display: none; }
  .quick { display: flex; flex-wrap: wrap; flex: none; width: 100%; max-width: 100%; min-width: 0; gap: 6px; box-sizing: border-box; }
  .quick > * { min-width: 0; max-width: 100%; box-sizing: border-box; }
  #speed, #arena-ctl, #stage-ctl { flex: 1 1 100%; flex-wrap: wrap; }
  #speed button, #arena-ctl .step { flex: 1 1 0; min-width: 0; }
  #arena-ctl select, #stage-ctl select { flex: 1 1 auto; min-width: 0; }
  .quick .slider select { min-width: 0; max-width: 100%; }
  #hero .coreline { display: flex; flex-wrap: wrap; min-width: 0; }
  #arenas { max-width: 100vw; }
  .rf-head, .rf-cols { width: auto; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  #reward-feed { max-width: calc(100vw - 24px); }
  .rf-counts { display: none; }
  .rf-items { height: 45px; }
  .sk-grid { grid-template-columns: minmax(0, 1fr); }
}

/* ===== Slow-motion scrubber, Brain X-Ray, Theater / Clean Stage, League Mix, Tale of the Tape, phone layout ===== */
#app { grid-template-columns: minmax(0, 1fr); }
#topbar { grid-row: 1; } #hero { grid-row: 2; } #arenas { grid-row: 3; } #stage-area { grid-row: 4; } #dvr { grid-row: 5; }

/* docked scrubber: below the arena view, never over it. ONE row: status pill | play / pause | timeline + ticks | time | speed | menu */
.dvr { display: flex; flex-wrap: nowrap; align-items: center; gap: 6px; padding: 4px 10px; background: var(--panel); border-top: 1px solid var(--line);
  box-sizing: border-box; min-width: 0; position: relative; z-index: var(--z-hud); }
.dvr > * { flex: none; }
.dvr button, .dvr select { font-size: 11.5px; padding: 3px 8px; min-width: 0; }
.dvr-live { display: inline-flex; align-items: center; gap: 5px; font-weight: 700; letter-spacing: .04em; border-radius: 999px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.dvr-live i { color: var(--dim); font-style: normal; font-size: 10px; }
.dvr-live.on, .dvr-live[data-tone="live"] { border-color: #ff4757; color: #ff4757; }
.dvr-live.on i { color: #ff4757; animation: dvr-pulse 1.4s ease-in-out infinite; }
.dvr-live[data-tone="paused"] { border-color: var(--amber, #ffb020); color: var(--amber, #ffb020); }
.dvr-live[data-tone="replay"] { border-color: var(--cyan); color: var(--cyan); }
@keyframes dvr-pulse { 50% { opacity: .35; } }
.dvr-icon { width: 32px; padding: 2px 0 !important; text-align: center; font-size: 15px !important; line-height: 1.1; }
.dvr-time { font: 11px var(--mono); color: var(--dim); white-space: nowrap; font-variant-numeric: tabular-nums; }
.dvr.scrub .dvr-time { color: var(--amber, #ffb020); }
.dvr-speed { min-width: 44px; border-radius: 999px; font: 700 11px var(--mono) !important; }
.dvr-speed:not([data-rate="1"]) { background: rgba(34, 211, 238, .16); border-color: var(--cyan); color: var(--cyan); }
.dvr-track { position: relative; flex: 1 1 auto !important; min-width: 60px; height: 26px; }
.dvr-track input[type="range"] { position: absolute; left: 0; right: 0; bottom: 0; width: 100%; height: 16px; margin: 0; accent-color: var(--cyan); }
.dvr-marks { position: absolute; left: 7px; right: 7px; top: 0; height: 10px; pointer-events: none; }
.dvr-mark { position: absolute; top: 0; width: 8px; height: 10px; padding: 0 !important; transform: translateX(-50%); border-radius: 2px; border: 1px solid #000; pointer-events: auto; cursor: pointer; background: #22d3ee; }
.dvr-mark.combo { background: #ffb020; }
.dvr-mark.crit { background: #f97316; }
.dvr-mark.clutch { background: #2ed573; }
.dvr-mark.death { background: #ff4757; }
.dvr-mark:hover, .dvr-mark:focus-visible { outline: 2px solid #fff; z-index: 2; }
/* the compact source / highlights menu: opens upwards, over the scrubber's own row (never over the arena's HUD) */
.dvr-menu { position: relative; }
.dvr-menu > summary { list-style: none; cursor: pointer; padding: 2px 9px; border: 1px solid var(--line); border-radius: 6px; color: var(--text); font-size: 14px; line-height: 1.2; user-select: none; }
.dvr-menu > summary::-webkit-details-marker { display: none; }
.dvr-menu[open] > summary { border-color: var(--cyan); color: var(--cyan); }
.dvr-pop { position: absolute; right: 0; bottom: calc(100% + 6px); display: grid; gap: 6px; padding: 8px; min-width: 220px; max-width: min(320px, calc(100vw - 16px));
  background: var(--panel); border: 1px solid var(--line); border-radius: 8px; box-shadow: 0 8px 24px rgba(0, 0, 0, .45); z-index: calc(var(--z-hud) + 3); }
.dvr-src { display: grid; gap: 3px; font-size: 11px; color: var(--dim); }
.dvr-source { width: 100%; max-width: 100%; }
.dvr-btns { display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px; }
.dvr-btns button { white-space: nowrap; text-align: left; }

/* Brain X-Ray (docked in the feature strip) */
.xr-btn { padding: 1px 8px; font-size: 11px; pointer-events: auto; }
.xr-btn.on, .xr-btn[aria-pressed="true"] { background: rgba(34, 211, 238, .16); border-color: var(--cyan); color: var(--cyan); }
.xray { display: flex; flex-wrap: wrap; align-items: center; gap: 3px 6px; flex: 1 1 100%; min-width: 0; font: 10.5px var(--mono); }
.xray[hidden] { display: none; }
.xr-win { display: inline-flex; align-items: center; gap: 5px; padding: 1px 6px; border: 1px solid var(--line); border-radius: 5px; }
.xr-win i, .xr-head i { color: var(--dim); font-style: normal; margin-right: 3px; }
.xr-bar { display: inline-block; width: 70px; height: 7px; background: #1e293b; border-radius: 4px; overflow: hidden; }
.xr-bar u { display: block; height: 100%; background: var(--cyan); text-decoration: none; }
.xr-win[data-tone="good"] .xr-bar u { background: #2ed573; }
.xr-win[data-tone="bad"] .xr-bar u { background: #ff4757; }
.xr-win[data-tone="mid"] .xr-bar u { background: #ffb020; }
.xr-head { padding: 1px 5px; border: 1px solid var(--line); border-radius: 5px; white-space: nowrap; color: var(--text); }
.xr-head b { color: var(--cyan); font-weight: 700; }
.xr-none { color: var(--dim); }
.pov-pill { display: none; }
#pov-mirror { display: none; }
#tk-eye-xray { margin-top: 4px; }

/* Tuning: the active KIT style badge (same source as the top-bar KIT selector) + the highlighted Pro Kit & Balance button */
.kit-badge { display: inline-flex; align-items: center; padding: 2px 9px; border: 1px solid var(--line); border-radius: 999px; font-size: 11.5px; color: var(--dim); white-space: nowrap; }
.kit-badge[data-state="style"] { color: var(--cyan); border-color: var(--cyan); background: rgba(34, 211, 238, .12); }
#pro-presets button.on { background: rgba(34, 211, 238, .16); border-color: var(--cyan); color: var(--cyan); }
/* Theater, at the end of the stage toolbar */
.pov-tool { padding: 3px 8px; font-size: 11.5px; }
.pov-tool.on, .pov-tool[aria-pressed="true"] { background: rgba(34, 211, 238, .16); border-color: var(--cyan); color: var(--cyan); }
.ctl-toggle { display: none; }
.league-ctl button.on { background: rgba(34, 211, 238, .16); border-color: var(--cyan); color: var(--cyan); }

/* Theater (the one distraction-free view; Esc leaves): no KPI cards / controls, no Control Hub drawer, no reward log, no floating
   reward labels; the stage toolbar stays so the camera and the fighter can still be switched */
body.theater #hero, body.theater #reward-feed, body.theater #drawer, body.theater #flashes { display: none; }
body.theater #app { grid-template-rows: auto 0 40px minmax(0, 1fr) auto; }

/* Tale of the Tape */
.tape { max-width: 420px; }
.tape-table { width: 100%; border-collapse: collapse; margin: 8px 0; font: 13px var(--mono); }
.tape-table th, .tape-table td { padding: 6px 8px; border-top: 1px solid var(--line); text-align: center; }
.tape-table thead th { border-top: 0; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 130px; }
.tape-table th.red { color: var(--red); } .tape-table th.blue { color: var(--blue); }
.tape-table tbody th { text-align: left; color: var(--dim); font-weight: 600; }
.tape-table td.lead { color: #2ed573; font-weight: 700; }
.tape-diag { display: grid; gap: 6px; margin: 4px 0 8px; }
.tape-diag[hidden] { display: none; }
.td-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; padding: 6px 8px; border: 1px solid var(--line); border-radius: 8px; font-size: 12px; min-width: 0; }
.td-row b.red { color: var(--red); } .td-row b.blue { color: var(--blue); }
.td-row span { flex: 1 1 180px; min-width: 0; overflow-wrap: anywhere; }
.td-row button { flex: 0 0 auto; padding: 3px 10px; font-size: 12px; }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }

/* Phones: portrait <= 768 px and landscape <= 960 x 520. The Split PiP / Radar boxes are stacked directly under the arena
   (never over it, so they cannot cover TEAM A / TEAM B, the key strip or the reward log), the controls fold into one thin bar. */
@media (max-width: 768px), (max-width: 960px) and (max-height: 520px) {
  #topbar { flex-wrap: wrap; row-gap: 4px; padding: 4px 8px; min-height: 0; max-width: 100vw; box-sizing: border-box; }
  #topbar > *, #topbar .pills, .actions, #mode-go { min-width: 0; max-width: 100%; flex-wrap: wrap; }
  .conn span { max-width: 40vw; }
  #hero { gap: 4px 6px; padding: 4px 8px; max-height: none; overflow-x: hidden; overflow-y: visible; }
  .kpi label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .kpi small { display: none; }
  .quick { flex: 1 1 100%; gap: 4px 6px; }
  .ctl-toggle { display: inline-flex; align-items: center; gap: 4px; padding: 3px 10px; font-size: 11.5px; flex: 0 0 auto; }
  body:not(.ctl-open) .ctl-fold, body:not(.ctl-open) #arena-ctl, body:not(.ctl-open) #hero .coreline { display: none !important; }
  body.ctl-open #hero { max-height: 46vh; overflow-y: auto; }
  /* the stage toolbar: a tight 2-row grid (Arena + Theater, then Camera + Fighter), nothing clipped, no sideways scroll */
  #arenas { height: auto; display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "arena theater" "cam eyes";
    gap: 4px 6px; padding: 4px 8px; overflow: visible; white-space: normal; }
  .sb-arena { grid-area: arena; min-width: 0; }
  #theater-btn { grid-area: theater; }
  #pov-switch { grid-area: cam; min-width: 0; padding-left: 0; border-left: 0; }
  #pov-eyes { grid-area: eyes; padding-left: 0; border-left: 0; }
  #pov-eyes button { padding: 3px 6px; font-size: 11px; }
  #app { grid-template-rows: auto auto auto minmax(0, 1fr) auto; }
  body.theater #app { grid-template-rows: auto 0 auto minmax(0, 1fr) auto; }

  #stage-area { display: flex; flex-direction: column; }
  #scene { position: relative; inset: auto; flex: 1 1 auto; min-height: 150px; width: 100%; order: 0; }
  #labels, #flashes { inset: 0 auto auto 0; width: var(--scene-w, 100%); height: var(--scene-h, 100%); }
  #hud-left { position: relative; left: auto; bottom: auto; order: 2; flex: 0 1 auto; max-width: 100%; max-height: 38%; overflow-y: auto; padding: 4px 6px; box-sizing: border-box;
    gap: 4px; pointer-events: auto; background: var(--bg); border-top: 1px solid var(--line); }
  #stage-area:has(#drawer:not(.closed)) #hud-left { max-width: 100%; }
  #teams { width: 100%; gap: 4px; }
  .team { flex: 1 1 0; width: auto; min-width: 0; padding: 4px 6px; }
  .hp { grid-template-columns: 56px 1fr 30px; }
  #keys { transform: none; max-width: 100%; box-sizing: border-box; padding: 3px; gap: 2px; }
  #keys kbd { min-width: 18px; padding: 2px 3px; font-size: 10px; }
  #keys kbd.wide { min-width: 0; }
  .pov-switch .pov-label { display: none; }
  .pov-switch button { padding: 3px 6px; font-size: 11px; }

  /* Split PiP: a box under the arena, 185 px tall, full width */
  #pov-frame.pip { position: relative; order: 1; top: auto; right: auto; left: auto; flex: 0 0 185px; width: 100%; height: 185px; border-radius: 0;
    border-width: 1px 0; background: #090d16; pointer-events: auto; }
  #stage-area:has(#drawer:not(.closed)) #pov-frame.pip { right: auto; }
  #pov-frame.pip #pov-view { position: relative; flex: 1 1 auto; min-height: 0; width: 100%; aspect-ratio: auto; }
  #pov-frame.pip #pov-mirror { display: block; position: absolute; inset: 0; width: 100%; height: 100%; }
  #pov-frame.pov .pov-strip { left: 6px; max-width: calc(100% - 12px); }
  /* the single-line pill replaces the chips + the gate badge */
  .pov-strip .pov-chips, .pov-strip .pov-gate { display: none; }
  .pov-pill { display: block; flex: 1 1 0; letter-spacing: -.02em; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 1px 8px; border: 1px solid var(--line);
    border-radius: 999px; font: 700 11px var(--mono); }
  .pov-pill[data-tone="ok"] { color: #04140b; background: #2ed573; border-color: #2ed573; }
  .pov-pill[data-tone="warn"] { color: #1b1200; background: #ffb020; border-color: #ffb020; }
  .pov-pill[data-tone="bad"] { color: #fff; background: #c0283a; border-color: #ff4757; }
  .pov-pill[data-tone="idle"] { color: var(--dim); }
  .pov-strip { flex-wrap: wrap; gap: 3px 4px; padding: 3px 4px; }
  .xr-bar { width: 44px; }
  .xr-head i { font-size: 9px; margin-right: 2px; }
  .xr-head { padding: 1px 4px; }
  .dvr { padding: 3px 6px; gap: 4px; }
  .dvr button { padding: 3px 6px; }
  .dvr-time { font-size: 10px; }
  .dvr-speed { min-width: 38px; }
  .dvr-btns { grid-template-columns: minmax(0, 1fr); }

  /* the Server Bot's radar / eye split: one column, each card full width under the other */
  .tk-spec { grid-template-columns: minmax(0, 1fr); }
  .tk-spec .tk-eye-card { grid-column: auto; }
}
/* landscape phones: arena on the left, PiP + HUD in a column on the right, so nothing is squeezed to nothing */
@media (max-width: 960px) and (max-height: 520px) {
  #hero { flex-direction: row; flex-wrap: wrap; align-items: center; overflow: visible; }
  #hero > .kpis, .kpis { grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 4px; flex: 1 1 auto; width: auto; max-width: 60%; }
  .kpi { padding: 2px 5px; border-radius: 8px; }
  .kpi label { font-size: 8.5px; letter-spacing: .05em; }
  .kpi b { font-size: 14px; line-height: 1.1; }
  .quick { flex: 1 1 0; }
  #stage-area { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 330px); grid-template-rows: auto minmax(0, 1fr); }
  #scene { grid-column: 1; grid-row: 1 / -1; min-height: 0; height: 100%; }
  #pov-frame.pip { grid-column: 2; grid-row: 1; flex: none; height: 118px; }
  #hud-left { grid-column: 2; grid-row: 2; max-height: none; min-height: 0; border-top: 0; border-left: 1px solid var(--line); }
  #pov-frame[hidden] ~ #hud-left, #stage-area:not(:has(#pov-frame.pip:not([hidden]))) #hud-left { grid-row: 1 / -1; }
  #teams { flex-direction: column; }
  .team { flex: none; }
  #reward-feed { display: none; }
}
`;
