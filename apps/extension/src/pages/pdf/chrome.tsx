import { useEffect, useRef, useState } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { Button } from '@meng/ui/components/button';
import { IconButton } from '@meng/ui/components/icon-button';
import { Input } from '@meng/ui/components/input';
import { Mascot } from '@meng/ui/components/mascot';
import { Popover, PopoverContent, PopoverTrigger } from '@meng/ui/components/popover';
import { Spinner } from '@meng/ui/components/spinner';
import { Switch } from '@meng/ui/components/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@meng/ui/components/tooltip';
import type { Translate } from '@meng/ui/i18n';
import { cn } from '@meng/ui/lib/utils';
import { Check, ChevronDown, ChevronUp, CircleAlert, CircleCheck, Columns2, FileText, FolderOpen, Globe, ImageOff, Info, Laptop, Link2, LockKeyhole, MessageSquare, Minus, PanelLeft, Plus, RotateCw, Save, ScanText, Search, Trash2, TriangleAlert, Undo2, X } from 'lucide-react';
import type { PdfTab } from '../../protocol.ts';
import type { Engine, FindResult } from './engine.ts';
import type { Recent } from './recent.ts';
import { agoText, sourceText } from './recent.ts';
import { Seg } from './seg.tsx';

/** A dock button: borderless, the sunk fill while its menu or panel is open, its name and shortcut (`keys`) in Meng's tooltip. */
function Tool({ label, keys, onClick, pressed, children, ...rest }: { label: string; keys?: string; onClick?: () => void; pressed?: boolean; children: ReactNode; [hook: `data-${string}`]: string }) {
  return (
    <IconButton label={label} keys={keys} aria-pressed={pressed} onClick={onClick}
      className={`rounded-full ${pressed ? 'bg-sunk shadow-[inset_0_0_0_1px_var(--hair)] hover:bg-sunk' : ''}`} {...rest}>{children}</IconButton>
  );
}
/** Meng's tooltip over a control whose words are cut short or that says more than its name: the full address of a file, the chapter. */
function Hint({ text, side = 'top', children }: { text: string; side?: 'top' | 'right' | 'bottom' | 'left'; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side={side} className="max-w-sm break-all">{text}</TooltipContent>
    </Tooltip>
  );
}
const Sep = () => <span className="mx-1 h-5 w-px shrink-0 bg-hair" aria-hidden="true" />;
/** A small label over a group: inset to the item text in a menu, flush with the edge on a card. */
const Over = ({ children, flush = false }: { children: ReactNode; flush?: boolean }) =>
  <p className={`${flush ? 'px-0' : 'px-1.5'} pt-1 pb-2 text-xs leading-4 font-medium text-ink-muted`}>{children}</p>;
const MenuSep = () => <hr className="-mx-2.5 my-2 border-hair" />;
function MenuItem({ icon, onClick, children, end, disabled, ...rest }: { icon: ReactNode; onClick: () => void; children: ReactNode; end?: ReactNode; disabled?: boolean; [hook: `data-${string}`]: string }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} {...rest}
      className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm font-medium text-ink outline-none hover:bg-sunk focus-visible:ring-2 focus-visible:ring-ring disabled:text-ink-muted disabled:hover:bg-transparent [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-ink-muted">
      {icon}<span className="min-w-0 flex-1 truncate">{children}</span>{end}
    </button>
  );
}

/** Where the notes stand against the file itself: `unknown` while the file is read for them, `none` with no notes at all. Meng writes no notes into
 *  a file that is `locked` with a password or whose permissions forbid them (`barred`). */
export type SaveState = 'unknown' | 'none' | 'unsaved' | 'saving' | 'saved' | 'locked' | 'barred';
/** `inPlace`: the file can be written where it is (picked or dropped on this computer); any other is saved as a new file. `signed`: a file on this
 *  computer saved as a new file because a digital signature covers it, which the reader is told. */
export interface SaveWay { state: SaveState; inPlace: boolean; signed: boolean; onSave: () => void }
const saveKey = (): string => (/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘S' : 'Ctrl+S');
/** The bronze of a lookup kept only on this device: notes not yet in the file are kept only on this device too. */
const UNSAVED = '#9a5b12';

/** The notes' line of the file menu: save them into the file, or that they are there. */
function SaveItem({ t, save }: { t: Translate; save: SaveWay }) {
  if (save.state === 'none' || save.state === 'unknown') return null;
  if (save.state === 'locked' || save.state === 'barred') {
    return <MenuItem icon={<LockKeyhole />} onClick={() => {}} disabled data-meng-pdf-save={save.state}>{t(save.state === 'locked' ? 'viewer.saveLocked' : 'viewer.saveBarred')}</MenuItem>;
  }
  const label = save.state === 'saving' ? t('viewer.saving') : save.state === 'saved' ? t('viewer.savedToFile') : t(save.inPlace ? 'viewer.saveToFile' : 'viewer.saveAsCopy');
  const icon = save.state === 'saving' ? <Spinner /> : save.state === 'saved' ? <Check /> : <Save />;
  return (
    <>
    <MenuItem icon={icon} onClick={save.onSave} disabled={save.state === 'saving'} data-meng-pdf-save={save.state}
      end={save.state === 'unsaved'
        ? <><span className="size-2 shrink-0 rounded-full" style={{ background: UNSAVED }} aria-hidden="true" /><kbd className="font-sans text-xs font-medium text-ink-muted">{saveKey()}</kbd></>
        : <kbd className="font-sans text-xs font-medium text-ink-muted">{saveKey()}</kbd>}>
      {label}
    </MenuItem>
    {save.signed && save.state !== 'saved' && <SignedLine t={t} className="px-2.5 pb-1.5 pl-9" />}
    </>
  );
}
/** Why a file on this computer is saved as a new file. */
export function SignedLine({ t, className }: { t: Translate; className: string }) {
  return <p className={`text-xs leading-4 font-medium text-ink-muted ${className}`} data-meng-pdf-signed="">{t('viewer.signedCopy')}</p>;
}

const ZOOM_MIN = 10;
const ZOOM_MAX = 1000;
/** The "118%" menu: zoom by step or by a typed percent, the three fits, rotate and the split. It opens upward from the dock. */
function ViewMenu({ t, engine, scale, split, onSplit, onJump, scan }: {
  t: Translate; engine: Engine; scale: { value: string; percent: number }; split: boolean; onSplit: () => void; onJump: () => void; scan: ScanWay | null;
}) {
  const [typed, setTyped] = useState(`${scale.percent}%`);
  useEffect(() => setTyped(`${scale.percent}%`), [scale.percent]);
  const commit = () => {
    const number = Number.parseFloat(typed.replace(',', '.'));
    if (!Number.isFinite(number)) return setTyped(`${scale.percent}%`);
    onJump();
    engine.setScale(String(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, number)) / 100));
  };
  const fit = scale.value === 'auto' || scale.value === 'page-fit' || scale.value === 'page-width' ? scale.value : 'custom';
  return (
    <div className="grid" data-meng-view-menu>
      <Over>{t('viewer.zoom')}</Over>
      <div className="flex items-center gap-2 px-1 pb-2.5">
        <IconButton variant="secondary" size="icon-sm" label={t('viewer.zoomOut')} keys="Ctrl −" onClick={() => { onJump(); engine.zoom(-1); }}><Minus /></IconButton>
        <Input value={typed} aria-label={t('viewer.zoomLevel')} title={t('viewer.zoomTyped')} onChange={(event) => setTyped(event.target.value)} data-meng-zoom-input
          onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); commit(); } }} onBlur={commit}
          className="h-9 min-w-0 flex-1 border-hair text-center font-medium tabular-nums" />
        <IconButton variant="secondary" size="icon-sm" label={t('viewer.zoomIn')} keys="Ctrl +" onClick={() => { onJump(); engine.zoom(1); }}><Plus /></IconButton>
      </div>
      <div className="px-1 pb-1">
        <Seg label={t('viewer.fit')} value={fit} onChange={(value) => { if (value !== 'custom') { onJump(); engine.setScale(value); } }} options={[
          { value: 'auto', label: t('viewer.zoomAuto') },
          { value: 'page-fit', label: t('viewer.zoomPageFit') },
          { value: 'page-width', label: t('viewer.zoomPageWidth') },
        ]} />
      </div>
      <MenuSep />
      <MenuItem icon={<RotateCw />} onClick={() => { onJump(); engine.rotate(); }} data-meng-rotate="">{t('viewer.rotate')}</MenuItem>
      <label className="flex min-h-11 items-center justify-between gap-2.5 px-2.5 text-sm font-medium">
        <span className="inline-flex items-center gap-2.5"><Columns2 className="size-4 text-ink-muted" />{t('viewer.split')}</span>
        <Switch checked={split} onCheckedChange={onSplit} aria-label={t('viewer.split')} data-meng-split-switch="" />
      </label>
      {scan !== null && scan.kept > 0 && (
        <label className="flex min-h-11 items-center justify-between gap-2.5 px-2.5 text-sm font-medium" title={t('viewer.scan.unsureHint')}>
          <span className="inline-flex items-center gap-2.5"><ScanText className="size-4 text-ink-muted" />{t('viewer.scan.unsure')}</span>
          <Switch checked={scan.unsure} onCheckedChange={scan.onUnsure} aria-label={t('viewer.scan.unsure')} data-meng-unsure-switch="" />
        </label>
      )}
    </div>
  );
}

/** The PDFs open in other tabs: on the empty screen and in the file menu. Hidden when there are none. */
function OtherTabs({ t, tabs, onPick, variant }: { t: Translate; tabs: PdfTab[] | null; onPick: (tab: PdfTab) => void; variant: 'menu' | 'card' }) {
  if (tabs !== null && tabs.length === 0) return null;
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5 text-left">
      <Over flush={variant === 'card'}>{t('viewer.tabs')}</Over>
      {tabs === null ? <Spinner className="mx-2" /> : (
        <ul className={variant === 'card' ? 'grid grid-cols-[minmax(0,1fr)] gap-1.5' : 'grid grid-cols-[minmax(0,1fr)]'} data-meng-pdf-tabs>
          {tabs.map((tab) => (
            <li key={tab.url}>
              {variant === 'menu' ? <MenuItem icon={<FileText />} onClick={() => onPick(tab)}>{tab.title}</MenuItem> : (
                <Hint text={tab.url}><button type="button" onClick={() => onPick(tab)}
                  className="flex w-full items-center gap-3 rounded-xl border border-hair bg-surface px-3 py-2 text-left shadow-xs outline-none hover:bg-well focus-visible:ring-2 focus-visible:ring-ring">
                  <FileText className="size-4 shrink-0 text-ink-muted" />
                  <span className="grid min-w-0">
                    <span className="truncate text-sm font-medium">{tab.title}</span>
                    <span className="truncate text-xs text-ink-muted">{tab.url.replace(/^https?:\/\//, '')}</span>
                  </span>
                </button></Hint>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function UrlForm({ t, onOpen }: { t: Translate; onOpen: (url: string) => void }) {
  const [url, setUrl] = useState('');
  return (
    <form className="flex w-full gap-2" onSubmit={(event) => { event.preventDefault(); onOpen(url); }}>
      <Input autoFocus placeholder="https://…/file.pdf" aria-label={t('viewer.urlLabel')} title={t('viewer.urlLabel')} value={url} onChange={(event) => setUrl(event.target.value)}
        className="h-9 min-w-0 flex-1" data-meng-pdf-url />
      <Button type="submit" variant="secondary" data-meng-pdf-open>{t('viewer.openUrl')}</Button>
    </form>
  );
}

/** The files opened before, newest first. On the empty screen a card per file: name, source and time below it, the page on the right.
 *  In the file menu one line per file: name and page, with the source and time in the tooltip. The remove button takes the page's place on hover or focus. */
function RecentList({ t, recent, now, onOpen, onForget, variant }: { t: Translate; recent: Recent[]; now: number; onOpen: (row: Recent) => void; onForget: (row: Recent) => void; variant: 'menu' | 'card' }) {
  if (recent.length === 0) return null;
  const card = variant === 'card';
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5 text-left">
      <Over flush={card}><span title={t('viewer.recentHint')}>{t('viewer.recent')}</span></Over>
      <ul className={card ? 'grid max-h-[min(420px,45svh)] grid-cols-[minmax(0,1fr)] gap-1.5 overflow-y-auto' : 'grid grid-cols-[minmax(0,1fr)]'} data-meng-recent={variant}>
        {recent.map((row) => {
          const source = sourceText(t, row.source);
          const ago = agoText(t, row.openedAt, now);
          const page = t(card ? 'viewer.recentPage' : 'viewer.recentPageShort', { page: Math.min(row.page, row.pages), total: row.pages });
          const Icon = row.source.kind === 'web' ? Globe : Laptop;
          const where = row.source.kind === 'web' ? row.source.url : `${row.name} · ${source}`;
          return (
            <li key={row.id} className="group relative" data-meng-recent-row={row.source.kind}>
              <Hint text={card ? where : `${where} · ${ago}`}><button type="button" onClick={() => onOpen(row)} aria-label={t('viewer.recentOpen', { name: row.name, source, ago })}
                className={card
                  ? 'flex w-full items-center gap-3 rounded-xl border border-hair bg-surface px-3 py-2 text-left shadow-xs outline-none hover:bg-well focus-visible:ring-2 focus-visible:ring-ring'
                  : 'flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2.5 text-left outline-none hover:bg-sunk focus-visible:ring-2 focus-visible:ring-ring'}>
                <Icon className={`${card ? 'size-4.5' : 'size-4'} shrink-0 text-ink-muted`} />
                {card ? (
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate text-sm leading-5 font-medium text-ink">{row.name}</span>
                    <span className="truncate text-xs leading-4 text-ink-muted">{source} · {ago}</span>
                  </span>
                ) : <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{row.name}</span>}
                <span className="shrink-0 pl-2 text-xs leading-4 font-medium text-ink-muted tabular-nums group-focus-within:invisible group-hover:invisible" data-meng-recent-page>{page}</span>
              </button></Hint>
              <IconButton size="icon-sm" label={t('viewer.recentRemove', { name: row.name })} side="left"
                onClick={() => onForget(row)} data-meng-recent-remove=""
                className={`absolute top-1/2 ${card ? 'right-2' : 'right-1'} -translate-y-1/2 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100`}><X /></IconButton>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export interface OpenWays {
  pick: () => void; url: (url: string) => void; tab: (tab: PdfTab) => void; tabs: PdfTab[] | null;
  /** The files opened before, without the one being read; `null` while they load. */
  recent: Recent[] | null; reopen: (row: Recent) => void; forget: (row: Recent) => void; now: number;
}
const MENU_RECENT = 5;

/** The file menu, at the end of the dock: the file being read, then the other ways to open a file. */
/** What Meng read in the pictures of the open file: how many pages this device keeps, the whole file being read, and the reader's choices about them. */
export interface ScanWay {
  kept: number; seen: boolean; whole: { done: number; total: number } | null; unsure: boolean;
  onWhole: (on: boolean) => void; onForget: () => void; onUnsure: (on: boolean) => void;
}
/** The file menu's lines on the words read in pictures: read the whole file (or stop), and how many pages this device keeps, with a button to erase them. */
function ScanItems({ t, scan, pages }: { t: Translate; scan: ScanWay; pages: number }) {
  if (!scan.seen && scan.kept === 0) return null;
  const reading = scan.whole !== null && scan.whole.done < scan.whole.total;
  return (
    <>
      <MenuSep />
      {reading ? (
        <MenuItem icon={<Spinner />} onClick={() => scan.onWhole(false)} data-meng-scan-whole="reading"
          end={<span className="text-xs font-medium text-ink-muted tabular-nums">{t('viewer.scan.stop')}</span>}>
          {t('viewer.scan.wholeCount', { done: scan.whole!.done, total: scan.whole!.total })}
        </MenuItem>
      ) : scan.kept < pages && <MenuItem icon={<ScanText />} onClick={() => scan.onWhole(true)} data-meng-scan-whole="">{t('viewer.scan.whole')}</MenuItem>}
      {scan.kept > 0 && (
        <div className="flex min-h-10 items-center gap-2.5 pr-1 pl-2.5" data-meng-scan-kept={scan.kept}>
          <span className="grid min-w-0 flex-1">
            <span className="text-sm font-medium">{t('viewer.scan.kept')}</span>
            <span className="text-xs font-medium text-ink-muted">{t('viewer.scan.keptPages', { pages: scan.kept })}</span>
          </span>
          <Button size="sm" variant="destructive-quiet" onClick={scan.onForget} data-meng-scan-forget=""><Trash2 data-icon="inline-start" />{t('viewer.scan.forget')}</Button>
        </div>
      )}
    </>
  );
}

function FileMenu({ t, title, pages, page, ways, save, scan, onReport }: {
  t: Translate; title: string; pages: number; page: number; ways: OpenWays; save: SaveWay; scan: ScanWay | null; onReport: () => void;
}) {
  const [pasting, setPasting] = useState(false);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)]">
      <div className="px-2.5 pt-1.5 pb-1">
        <b className="block text-sm leading-5 font-medium [overflow-wrap:anywhere]">{title}</b>
        <span className="text-xs font-medium text-ink-muted">{t('viewer.fileNow', { pages, page })}</span>
      </div>
      <SaveItem t={t} save={save} />
      {scan !== null && <ScanItems t={t} scan={scan} pages={pages} />}
      {ways.recent !== null && ways.recent.length > 0 && (
        <><MenuSep /><RecentList t={t} recent={ways.recent.slice(0, MENU_RECENT)} now={ways.now} onOpen={ways.reopen} onForget={ways.forget} variant="menu" /></>
      )}
      <MenuSep />
      <MenuItem icon={<FolderOpen />} onClick={ways.pick}>{t('viewer.openFile')}</MenuItem>
      <MenuItem icon={<Link2 />} onClick={() => setPasting(!pasting)} data-meng-pdf-paste="">{t('viewer.pasteUrl')}</MenuItem>
      {pasting && <div className="px-1 pt-1 pb-1.5"><UrlForm t={t} onOpen={ways.url} /></div>}
      {ways.tabs?.length !== 0 && <><MenuSep /><OtherTabs t={t} tabs={ways.tabs} onPick={ways.tab} variant="menu" /></>}
      <MenuSep />
      <MenuItem icon={<MessageSquare />} onClick={onReport} data-meng-report-open="">{t('viewer.report')}</MenuItem>
    </div>
  );
}

/** `focusKey`: each Ctrl+F while the field is open gives it the keyboard again, with its text selected, wherever the focus went meanwhile. */
function FindField({ t, engine, result, focusKey, onClose, onJump }: { t: Translate; engine: Engine; result: FindResult | null; focusKey: number; onClose: () => void; onJump: () => void }) {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, [focusKey]);
  const run = (previous: boolean, again: boolean) => {
    if (query === '') return;
    onJump();
    engine.find({ query, previous, again });
  };
  const none = result !== null && query !== '' && result.state === 'not_found';
  return (
    <div className="flex w-[min(500px,calc(100vw-48px))] items-center gap-1" role="search" data-meng-find>
      <span className="relative flex min-w-0 flex-1">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-muted" />
        <Input ref={input} value={query} placeholder={t('viewer.findPlaceholder')} aria-label={t('viewer.find')} aria-invalid={none}
          className="h-9 rounded-full border-hair pl-9"
          onChange={(event) => {
            setQuery(event.target.value);
            if (event.target.value !== '') {
              onJump();
              engine.find({ query: event.target.value, previous: false, again: false });
            }
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              run(event.shiftKey, true);
            } else if (event.key === 'Escape' && !event.nativeEvent.isComposing) onClose();
          }} />
      </span>
      <span className="min-w-19 text-center text-[13px] font-medium text-ink-soft tabular-nums" data-meng-find-count>
        {query === '' || result === null ? '' : none ? t('viewer.findNone') : result.total === 0 ? '' : t('viewer.findCount', { current: result.current, total: result.total })}
      </span>
      <Tool label={t('viewer.findPrev')} keys="Shift Enter" onClick={() => run(true, true)}><ChevronUp /></Tool>
      <Tool label={t('viewer.findNext')} keys="Enter" onClick={() => run(false, true)}><ChevronDown /></Tool>
      <Tool label={t('viewer.findClose')} onClick={onClose}><X /></Tool>
    </div>
  );
}

export type Menu = 'view' | 'file' | null;
/** The dock: a small floating bar at the bottom centre of the reading area. Collapsed, it shrinks in place to the page number. */
export function Dock({ t, open, engine, pages, page, chapter, scale, sidebar, split, finding, findFocus, found, menu, title, ways, save, scan,
  onSidebar, onPage, onFind, onCloseFind, onMenu, onSplit, onReveal, onJump, onHover, onReport }: {
  t: Translate; open: boolean; engine: Engine; pages: number; page: number; chapter: string | null; scale: { value: string; percent: number };
  sidebar: boolean; split: boolean; finding: boolean; findFocus: number; found: FindResult | null; menu: Menu; title: string; ways: OpenWays; save: SaveWay;
  scan: ScanWay | null;
  onSidebar: () => void; onPage: (page: number) => void; onFind: () => void; onCloseFind: () => void; onMenu: (menu: Menu) => void; onSplit: () => void;
  onReveal: () => void; onJump: () => void; onHover: (over: boolean) => void; onReport: () => void;
}) {
  const [input, setInput] = useState(String(page));
  useEffect(() => setInput(String(page)), [page]);
  /** A number out of range goes to the first or last page, and the field shows the page it went to, even when that is the page already shown. */
  const go = () => {
    const number = Number.parseInt(input, 10);
    if (!Number.isFinite(number)) return setInput(String(page));
    const target = Math.min(pages, Math.max(1, number));
    setInput(String(target));
    onPage(target);
  };
  const pageTitle = chapter === null ? t('viewer.pageHint') : `${chapter}. ${t('viewer.pageHint')}`;
  return (
    <div className="meng-dockwrap" data-open={open ? 'true' : 'false'} data-meng-dock={open ? 'open' : 'mini'}>
      <div className="meng-dock flex h-12 items-center gap-0.5 rounded-full border border-hair bg-surface px-1.5 whitespace-nowrap shadow-float" role="toolbar" aria-label={t('viewer.dock')} data-meng-toolbar
        onPointerEnter={() => onHover(true)} onPointerLeave={() => onHover(false)}>
        {finding ? <FindField t={t} engine={engine} result={found} focusKey={findFocus} onClose={onCloseFind} onJump={onJump} /> : (
          <>
            <Tool label={t('viewer.sidebarHint')} pressed={sidebar} onClick={onSidebar} data-meng-sidebar-toggle=""><PanelLeft className="size-4.5" /></Tool>
            <Sep />
            <form className="mx-1 flex items-center gap-1.5 text-[13px] font-medium text-ink-soft tabular-nums" title={pageTitle} onSubmit={(event) => { event.preventDefault(); go(); }}>
              <Input value={input} onChange={(event) => setInput(event.target.value)} onBlur={() => setInput(String(page))} inputMode="numeric"
                aria-label={t('viewer.page')} className="h-9 w-13.5 border-hair px-1 text-center text-sm font-medium text-ink tabular-nums" data-meng-page-input />
              <span data-meng-page-count>/ {pages}</span>
            </form>
            <Sep />
            <Tool label={t('viewer.find')} keys="Ctrl F" onClick={onFind}><Search className="size-4.5" /></Tool>
            <Popover open={menu === 'view'} onOpenChange={(next) => onMenu(next ? 'view' : null)}>
              <PopoverTrigger render={<IconButton variant="ghost" size="default" label={t('viewer.view')} data-meng-zoom={scale.value}
                className={`h-9 gap-1 rounded-full pr-2 pl-3 tabular-nums ${menu === 'view' ? 'bg-sunk shadow-[inset_0_0_0_1px_var(--hair)]' : ''}`} />}>
                <span>{scale.percent}%</span><ChevronUp className="size-3.5" />
              </PopoverTrigger>
              <PopoverContent side="top" align="end" sideOffset={14} className="w-75 gap-0 rounded-xl p-2">
                <ViewMenu t={t} engine={engine} scale={scale} split={split} onSplit={onSplit} onJump={onJump} scan={scan} />
              </PopoverContent>
            </Popover>
            <Popover open={menu === 'file'} onOpenChange={(next) => onMenu(next ? 'file' : null)}>
              <PopoverTrigger render={<IconButton label={save.state === 'unsaved' ? `${t('viewer.fileMenu')}. ${t('viewer.unsaved')}` : t('viewer.fileMenu')} data-meng-open-menu="" data-meng-unsaved={save.state === 'unsaved' ? '' : undefined}
                className={`relative rounded-full ${menu === 'file' ? 'bg-sunk shadow-[inset_0_0_0_1px_var(--hair)]' : ''}`} />}>
                <FolderOpen className="size-4.5" />
                {save.state === 'unsaved' && <span className="absolute top-1.5 right-1.5 size-2 rounded-full ring-2 ring-surface" style={{ background: UNSAVED }} aria-hidden="true" />}
              </PopoverTrigger>
              <PopoverContent side="top" align="end" sideOffset={14} className="w-86 gap-0 rounded-xl p-2">
                <FileMenu t={t} title={title} pages={pages} page={page} ways={ways} save={save} scan={scan} onReport={onReport} />
              </PopoverContent>
            </Popover>
          </>
        )}
      </div>
      <Hint text={chapter ?? t('viewer.showDockHint')}>
        <button type="button" className="meng-dockmini" onClick={onReveal} aria-label={t('viewer.showDock', { page, total: pages })} data-meng-dock-mini>{page} / {pages}</button>
      </Hint>
    </div>
  );
}

export type Notice =
  | { kind: 'progress'; text: string; share: number | null; hint?: string }
  | { kind: 'warn'; text: string; hint: string; count: string }
  | { kind: 'done'; text: string }
  /** Something the reader should know, with no failure: a page that is a picture (`picture`), or why a key press did nothing (`info`). */
  | { kind: 'info'; icon: 'info' | 'picture'; text: string; hint: string | null; onClose: (() => void) | null }
  /** Meng reading the words in a page's pictures, or what came of it: `busy` while it reads, `share` and `count` while it reads the whole file. */
  | { kind: 'scan'; text: string; hint: string | null; busy: boolean; share: number | null; count: string | null; action: { label: string; run: () => void } | null; onClose: (() => void) | null }
  /** A highlight just deleted: the line says how to bring it back (`keys`) and goes by itself, unless the pointer rests on it (`onHold`). */
  | { kind: 'undo'; text: string; keys: string; onUndo: () => void; onHold: (hold: boolean) => void }
  | { kind: 'error'; text: string; hint: string | null; onRetry: (() => void) | null; actions: Array<{ label: string; run: () => void }>; onClose: () => void };
/** One small card floating just above the dock, or above the page number when the dock is collapsed. Only while there is something to say. */
export function StatusPill({ t, notice, low, step, inline = false }: { t: Translate; notice: Notice; low: boolean; step?: string; inline?: boolean }) {
  const base = `meng-status ${inline ? 'is-inline' : low ? 'is-low' : ''} flex min-h-9.5 items-center gap-2.5 rounded-full border border-hair py-1.5 pr-4 pl-4 text-[13px] leading-[18px] whitespace-nowrap text-ink shadow-float`;
  if (notice.kind === 'progress') {
    return (
      <div className={`${base} bg-surface`} role="status" title={notice.hint} data-meng-progress={step}>
        <span className="meng-dots" aria-hidden="true"><i /><i /><i /></span>
        <b className="font-medium tabular-nums">{notice.text}</b>
        {notice.share !== null && <span className="h-1.5 w-27.5 overflow-hidden rounded-full bg-hair"><span className="block h-full rounded-full bg-ink-soft transition-[width]" style={{ width: `${notice.share * 100}%` }} /></span>}
      </div>
    );
  }
  if (notice.kind === 'done') {
    return (
      <div className={`${base} bg-surface`} role="status" data-meng-saved>
        <CircleCheck className="size-4 shrink-0 text-ink-soft" />
        <b className="font-medium">{notice.text}</b>
      </div>
    );
  }
  if (notice.kind === 'info') {
    const Icon = notice.icon === 'picture' ? ImageOff : Info;
    return (
      <div className={`${base} bg-surface ${notice.hint === null ? '' : 'items-start rounded-xl py-2.5'} ${notice.onClose === null ? '' : 'pr-2'}`} role="status" data-meng-info={notice.icon}>
        <Icon className={`size-4 shrink-0 text-ink-soft ${notice.hint === null ? '' : 'mt-px'}`} />
        {notice.hint === null ? <b className="font-medium">{notice.text}</b> : (
          <span className="grid max-w-[min(440px,56vw)] gap-0.5 whitespace-normal">
            <b className="font-medium">{notice.text}</b>
            <span className="text-ink-soft">{notice.hint}</span>
          </span>
        )}
        {notice.onClose !== null && <IconButton size="icon-sm" className={notice.hint === null ? '' : '-my-1'} label={t('viewer.dismiss')} onClick={notice.onClose} data-meng-info-close=""><X /></IconButton>}
      </div>
    );
  }
  if (notice.kind === 'scan') {
    return (
      <div className={`${base} bg-surface ${notice.hint === null ? '' : 'items-start rounded-xl py-2.5'} ${notice.onClose === null && notice.action === null ? '' : 'pr-2'}`}
        role="status" data-meng-scan-pill={notice.busy ? 'busy' : 'done'}>
        {notice.busy ? <span className={`meng-dots ${notice.hint === null ? '' : 'mt-1.5'}`} aria-hidden="true"><i /><i /><i /></span>
          : <ScanText className={`size-4 shrink-0 text-ink-soft ${notice.hint === null ? '' : 'mt-px'}`} />}
        {notice.hint === null ? <b className="font-medium">{notice.text}</b> : (
          <span className="grid max-w-[min(440px,56vw)] gap-0.5 whitespace-normal">
            <b className="font-medium">{notice.text}</b>
            <span className="text-ink-soft">{notice.hint}</span>
          </span>
        )}
        {notice.share !== null && <span className="h-1.5 w-27.5 shrink-0 self-center overflow-hidden rounded-full bg-hair"><span className="block h-full rounded-full bg-ink-soft transition-[width]" style={{ width: `${notice.share * 100}%` }} /></span>}
        {notice.count !== null && <b className="self-center font-medium tabular-nums">{notice.count}</b>}
        {notice.action !== null && <Button size="sm" variant="secondary" className={notice.hint === null ? '' : 'self-center'} onClick={notice.action.run} data-meng-scan-action="">{notice.action.label}</Button>}
        {notice.onClose !== null && <IconButton size="icon-sm" className={notice.hint === null ? '' : 'self-center'} label={t('viewer.dismiss')} onClick={notice.onClose} data-meng-scan-close=""><X /></IconButton>}
      </div>
    );
  }
  if (notice.kind === 'undo') {
    return (
      <div className={`${base} bg-surface pr-1.5`} role="status" data-meng-undo onPointerEnter={() => notice.onHold(true)} onPointerLeave={() => notice.onHold(false)}>
        <b className="font-medium">{notice.text}</b>
        <Button size="sm" variant="ghost" onClick={notice.onUndo} data-meng-undo-button="">
          <Undo2 data-icon="inline-start" />{t('viewer.undo')}<kbd className="font-sans text-xs font-medium text-ink-muted">{notice.keys}</kbd>
        </Button>
      </div>
    );
  }
  if (notice.kind === 'warn') {
    return (
      <div className={`${base} border-note-line bg-note`} role="status" data-meng-progress={step} data-meng-progress-hint="waiting">
        <TriangleAlert className="size-4 shrink-0 text-[#9a5b12]" />
        <b className="font-medium">{notice.text}</b><span>{notice.hint}</span><b className="font-medium tabular-nums">{notice.count}</b>
      </div>
    );
  }
  return (
    <div className={cn(base, 'w-max max-w-[min(540px,calc(100vw-24px))] flex-wrap items-start rounded-xl bg-red-soft py-2.5 pr-2 whitespace-normal')} role="alert" data-meng-error>
      <CircleAlert className="size-4 shrink-0 text-red-press" />
      <span className="grid min-w-0 flex-1 basis-48 gap-0.5">
        <b className="font-medium text-red-press">{notice.text}</b>
        {notice.hint !== null && <span>{notice.hint}</span>}
      </span>
      <span className="ml-auto flex flex-wrap items-center gap-2">
        {notice.actions.map((action) => <Button key={action.label} size="sm" variant="secondary" onClick={action.run} data-meng-error-action="">{action.label}</Button>)}
        {notice.onRetry !== null && <Button size="sm" variant="secondary" onClick={notice.onRetry} data-meng-error-retry="">{t('viewer.retry')}</Button>}
        <IconButton size="icon-sm" label={t('viewer.dismiss')} onClick={notice.onClose}><X /></IconButton>
      </span>
    </div>
  );
}

/** Before a file is open: the bird, one main button, a link to paste a URL, the recent files and the PDFs open in other tabs.
 *  `notice`: a failed open, shown above the card in the flow of the page so it never covers the list. */
export function EmptyScreen({ t, dragging, ways, notice }: { t: Translate; dragging: boolean; ways: OpenWays; notice: Notice | null }) {
  const [pasting, setPasting] = useState(false);
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center overflow-auto px-6 py-8">
      <span className="flex-1" />
      {notice !== null && <div className="mb-4 flex max-w-full justify-center"><StatusPill t={t} notice={notice} low={false} inline /></div>}
      <div className={`grid w-[min(540px,100%)] shrink-0 justify-items-center gap-3 rounded-xl border-2 border-dashed bg-surface px-8 pt-7 pb-5 text-center ${dragging ? 'border-ink-muted bg-cream' : 'border-line'}`} data-meng-drop>
        <Mascot pose="normal" size={88} />
        <h1 className="text-xl leading-7">{t('viewer.dropTitle')}</h1>
        <p className="max-w-100 text-base text-ink-soft">{t('viewer.hint')}</p>
        <Button size="lg" onClick={ways.pick}><FolderOpen data-icon="inline-start" />{t('viewer.openFile')}</Button>
        {pasting ? <UrlForm t={t} onOpen={ways.url} /> : (
          <button type="button" onClick={() => setPasting(true)} data-meng-pdf-paste
            className="rounded-md px-2 py-1.5 text-sm font-medium text-ink underline underline-offset-3 outline-none hover:text-red-deep focus-visible:ring-2 focus-visible:ring-ring">{t('viewer.pasteUrl')}</button>
        )}
        {ways.recent !== null && ways.recent.length > 0 && (
          <><hr className="mt-2 mb-0.5 w-full border-hair" /><div className="w-full"><RecentList t={t} recent={ways.recent} now={ways.now} onOpen={ways.reopen} onForget={ways.forget} variant="card" /></div></>
        )}
        {ways.tabs?.length !== 0 && <><hr className="mt-2 mb-0.5 w-full border-hair" /><div className="w-full"><OtherTabs t={t} tabs={ways.tabs} onPick={ways.tab} variant="card" /></div></>}
      </div>
      <span className="flex-1" />
    </div>
  );
}

/** A file dragged over the file being read: dropping it opens it in its place, which the reader is told before letting go. */
export function DropCover({ t }: { t: Translate }) {
  return (
    <div className="pointer-events-none absolute inset-0 z-40 grid place-items-center bg-paper/80 p-6" data-meng-drop-cover>
      <div className="grid w-[min(440px,100%)] justify-items-center gap-1.5 rounded-xl border-2 border-dashed border-ink-muted bg-surface px-8 py-7 text-center shadow-float">
        <FolderOpen className="mb-1 size-6 text-ink-soft" />
        <p className="text-base font-medium">{t('viewer.dropOpen')}</p>
        <p className="text-sm text-ink-soft">{t('viewer.dropOpenHint')}</p>
      </div>
    </div>
  );
}

/** While a file is fetched from a tab or opened, before anything can be read: the thinking bird. */
/** A file locked with a password, over whatever the viewer shows. `wrong`: the last password did not open it. Cancel gives the file up. */
export function PasswordForm({ t, name, wrong, onAnswer }: { t: Translate; name: string; wrong: boolean; onAnswer: (typed: string | null) => void }) {
  const [typed, setTyped] = useState('');
  return (
    <div className="absolute inset-0 z-30 grid place-items-center overflow-auto bg-paper px-6 py-8" data-meng-pdf-password={wrong ? 'wrong' : 'asked'}>
      <form className="grid w-[min(440px,100%)] justify-items-center gap-3 rounded-xl border border-hair bg-surface px-8 pt-7 pb-6 text-center shadow-float"
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          onAnswer(null);
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (typed !== '') onAnswer(typed);
        }}>
        <span className="grid size-10 place-items-center rounded-lg border border-hair bg-well text-ink-soft"><LockKeyhole /></span>
        <h1 className="text-xl leading-7">{t('viewer.passwordTitle')}</h1>
        <p className={`max-w-90 text-sm ${wrong ? 'font-medium text-red-press' : 'text-ink-soft'}`} role={wrong ? 'alert' : undefined}>
          {t(wrong ? 'viewer.passwordWrong' : 'viewer.passwordHint', { name })}
        </p>
        <Input type="password" autoFocus autoComplete="off" aria-label={t('viewer.passwordLabel')} placeholder={t('viewer.passwordLabel')} value={typed}
          onChange={(event) => setTyped(event.target.value)} />
        <div className="flex gap-2">
          <Button type="button" variant="ghost" onClick={() => onAnswer(null)}>{t('viewer.passwordCancel')}</Button>
          <Button type="submit" disabled={typed === ''}>{t('viewer.passwordOpen')}</Button>
        </div>
      </form>
    </div>
  );
}

export function LoadScreen({ title, detail, share, step }: { title: string; detail: string | null; share: number | null; step: string }) {
  return (
    <div className="grid min-h-0 flex-1 place-items-center overflow-auto px-6 py-8">
      <div className="grid justify-items-center gap-3.5 text-center" role="status" data-meng-progress={step}>
        <span className="meng-bob flex"><Mascot pose="think" size={120} /></span>
        <h1 className="text-xl leading-7">{title}</h1>
        {share !== null && <span className="h-1.5 w-85 overflow-hidden rounded-full bg-hair"><span className="block h-full rounded-full bg-ink-soft transition-[width]" style={{ width: `${share * 100}%` }} /></span>}
        {detail !== null && <p className="text-sm font-medium text-ink-soft tabular-nums">{detail}</p>}
      </div>
    </div>
  );
}
