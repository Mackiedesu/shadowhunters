import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, ChevronDown, ChevronUp, ScrollText } from 'lucide-react';
import {
  BLACK_CARD_TEMPLATES,
  HERMIT_CARD_TEMPLATES,
  WHITE_CARD_TEMPLATES,
  type CardTemplate,
} from '../data/cards';
import { getCardDesc, translateLogText } from '../i18n/cardTranslations';
import { TRANSLATIONS, type Lang } from '../i18n/translations';
import type { LogEntry } from '../types/game';

const ALL_CARDS_BY_NAME: CardTemplate[] = [
  ...BLACK_CARD_TEMPLATES,
  ...WHITE_CARD_TEMPLATES,
  ...HERMIT_CARD_TEMPLATES,
].sort((a, b) => b.name.length - a.name.length);

const CARD_BY_LOWER = new Map<string, CardTemplate>(
  ALL_CARDS_BY_NAME.map((c) => [c.name.toLowerCase(), c])
);

const CARD_NAME_REGEX = new RegExp(
  `(${ALL_CARDS_BY_NAME.map((c) =>
    c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  ).join('|')})(?![A-Za-z0-9])`,
  'gi'
);

const TOP_SIG_LIMIT = 24;
const TOP_THRESHOLD = 16;
const COLLAPSED_LOG_COUNT = 6;

function renderLogText(
  text: string,
  lang: Lang,
  onSelectCard: (card: CardTemplate) => void
): React.ReactNode {
  const translated = translateLogText(text, lang);
  const parts: React.ReactNode[] = [];
  let lastIdx = 0;
  CARD_NAME_REGEX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CARD_NAME_REGEX.exec(translated)) !== null) {
    const start = m.index;
    const prevChar = start > 0 ? translated[start - 1] : ' ';
    if (/[A-Za-z0-9]/.test(prevChar)) continue;
    const card = CARD_BY_LOWER.get(m[0].toLowerCase());
    if (!card) continue;
    if (start > lastIdx) parts.push(translated.slice(lastIdx, start));
    parts.push(
      <button
        type="button"
        key={`${start}_${card.id}`}
        className={`log-card-link ${card.deck}`}
        onClick={() => onSelectCard(card)}
        title={getCardDesc(card.id, card.description, lang)}
      >
        {m[0]}
      </button>
    );
    lastIdx = start + m[0].length;
  }
  if (lastIdx < translated.length) parts.push(translated.slice(lastIdx));
  return parts.length > 0 ? parts : translated;
}

interface Props {
  lang: Lang;
  logs: LogEntry[];
  onZoomImage: (src: string, alt: string, description?: string) => void;
}

export const BattleLogPanel: React.FC<Props> = ({ lang, logs, onZoomImage }) => {
  const t = TRANSLATIONS[lang];
  const [logCollapsed, setLogCollapsed] = useState(false);
  const [logFilter, setLogFilter] = useState<'all' | 'combat' | 'cards'>('all');
  const [isScrolledDown, setIsScrolledDown] = useState(false);
  const [readUpToId, setReadUpToId] = useState(0);

  const logPanelRef = useRef<HTMLDivElement | null>(null);
  const logEntriesRef = useRef<HTMLDivElement | null>(null);
  const isTouchingLogRef = useRef<boolean>(false);
  const isAtTopRef = useRef<boolean>(true);
  const readingAnchorRef = useRef<{ id: number; offsetTop: number } | null>(null);
  const suppressScrollTrackRef = useRef<boolean>(false);
  const lastUserInputAtRef = useRef<number>(0);
  const prevScrollHeightRef = useRef<number>(0);
  const prevNewestLogIdRef = useRef<number>(0);
  const prevFilterRef = useRef<'all' | 'combat' | 'cards'>('all');
  const prevCollapsedRef = useRef<boolean>(false);
  const newestFilteredIdRef = useRef<number>(0);

  const filteredLogs = logs.filter((entry) => {
    if (logFilter === 'all') return true;
    if (logFilter === 'combat') {
      return entry.tone === 'combat' || entry.tone === 'heal' || entry.tone === 'death';
    }
    return entry.tone === 'card' || entry.tone === 'reveal';
  });

  const visibleLogs = logCollapsed ? logs.slice(0, COLLAPSED_LOG_COUNT) : filteredLogs;
  const newestVisibleLogId = visibleLogs[0]?.id ?? 0;
  const newestFilteredId = filteredLogs[0]?.id ?? 0;
  const topVisibleSig = visibleLogs
    .slice(0, TOP_SIG_LIMIT)
    .map((entry) => entry.id)
    .join(',');
  const visibleLogsSig = `${visibleLogs.length}:${topVisibleSig}`;

  const unreadCount =
    isScrolledDown && !logCollapsed && readUpToId > 0
      ? filteredLogs.filter((entry) => entry.id > readUpToId).length
      : 0;

  useEffect(() => {
    newestFilteredIdRef.current = newestFilteredId;
  }, [newestFilteredId]);

  const handleSelectFilter = (nextFilter: 'all' | 'combat' | 'cards') => {
    setLogFilter(nextFilter);
    setIsScrolledDown(false);
    setReadUpToId(0);
  };

  const handleToggleCollapse = () => {
    setLogCollapsed((v) => !v);
    setIsScrolledDown(false);
    setReadUpToId(0);
  };

  // Track user scroll reading position + isolate vertical touch scrolling inside .log-entries:
  // - If user is at/near the top (<= 16px), new logs stay pinned cleanly at top.
  // - If user scrolled down to read older logs, keep their exact reading anchor in place.
  // - On mobile/tablet WebViews, swiping inside the log scrolls only the log without chaining.
  useEffect(() => {
    const entriesEl = logEntriesRef.current;
    if (!entriesEl) return;

    const markUserInput = () => {
      lastUserInputAtRef.current = performance.now();
    };

    const onScroll = () => {
      if (suppressScrollTrackRef.current) return;
      const wasAtTop = isAtTopRef.current;
      const atTop = entriesEl.scrollTop <= TOP_THRESHOLD;
      isAtTopRef.current = atTop;
      setIsScrolledDown(!atTop);
      if (atTop) {
        readingAnchorRef.current = null;
        setReadUpToId(0);
        return;
      }
      if (wasAtTop) {
        setReadUpToId(newestFilteredIdRef.current);
      }
      const entriesTop = entriesEl.getBoundingClientRect().top;
      const items = entriesEl.querySelectorAll<HTMLElement>('.log-item');
      for (const item of items) {
        const rect = item.getBoundingClientRect();
        if (rect.bottom > entriesTop + 2) {
          const id = Number(item.dataset.logId || 0);
          if (id > 0) {
            readingAnchorRef.current = {
              id,
              offsetTop: rect.top - entriesTop,
            };
          }
          break;
        }
      }
    };

    let lastY = 0;
    const onTouchStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      markUserInput();
      isTouchingLogRef.current = true;
      lastY = e.touches[0].clientY;
    };

    const onTouchEnd = () => {
      markUserInput();
      isTouchingLogRef.current = false;
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      markUserInput();
      const canScroll = entriesEl.scrollHeight > entriesEl.clientHeight + 1;
      if (!canScroll) return;

      const curY = e.touches[0].clientY;
      const deltaY = curY - lastY;
      lastY = curY;

      const atTop = entriesEl.scrollTop <= 0;
      const atBottom =
        entriesEl.scrollTop + entriesEl.clientHeight >= entriesEl.scrollHeight - 1;

      if ((atTop && deltaY > 0) || (atBottom && deltaY < 0)) {
        // Prevent overscroll chaining to the outer page at top/bottom of log
        e.preventDefault();
      }
      e.stopPropagation();
    };

    entriesEl.addEventListener('scroll', onScroll, { passive: true });
    entriesEl.addEventListener('wheel', markUserInput, { passive: true });
    entriesEl.addEventListener('pointerdown', markUserInput, { passive: true });
    entriesEl.addEventListener('touchstart', onTouchStart, { passive: true });
    entriesEl.addEventListener('touchmove', onTouchMove, { passive: false });
    entriesEl.addEventListener('touchend', onTouchEnd, { passive: true });
    entriesEl.addEventListener('touchcancel', onTouchEnd, { passive: true });

    return () => {
      isTouchingLogRef.current = false;
      entriesEl.removeEventListener('scroll', onScroll);
      entriesEl.removeEventListener('wheel', markUserInput);
      entriesEl.removeEventListener('pointerdown', markUserInput);
      entriesEl.removeEventListener('touchstart', onTouchStart);
      entriesEl.removeEventListener('touchmove', onTouchMove);
      entriesEl.removeEventListener('touchend', onTouchEnd);
      entriesEl.removeEventListener('touchcancel', onTouchEnd);
    };
  }, []);

  // Snap .log-entries cleanly to whole log items inside the Battle Log frame:
  // - Expanded: fills available column height and snaps to whole log items
  // - Collapsed: shows up to 6 most recent logs at natural height, and snaps to whole
  //   log items if the parent column is shorter so no log is ever sliced horizontally
  // - When user is at top, new logs stay pinned cleanly at scrollTop = 0
  // - When user is scrolled down reading older logs, keep exact reading position without jumping
  useLayoutEffect(() => {
    const logPanelEl = logPanelRef.current;
    const entriesEl = logEntriesRef.current;
    if (!logPanelEl || !entriesEl) return;

    const parentEl = logPanelEl.parentElement;
    const isConstrainedParent = (el: HTMLElement | null): el is HTMLElement => {
      if (!el) return false;
      const cs = window.getComputedStyle(el);
      if (cs.display === 'contents' || cs.display === 'none') return false;
      return (
        cs.display === 'flex' &&
        (cs.overflowY === 'hidden' ||
          cs.overflowY === 'clip' ||
          cs.overflowY === 'auto' ||
          cs.overflowY === 'scroll')
      );
    };

    const getPanelBudgetHeight = (): number | null => {
      if (!logCollapsed) {
        return logPanelEl.clientHeight > 0 ? logPanelEl.clientHeight : null;
      }
      if (!isConstrainedParent(parentEl)) {
        return null;
      }
      const parentInnerH = parentEl.clientHeight;
      if (parentInnerH <= 0) return null;

      const parentCs = window.getComputedStyle(parentEl);
      const parentPadY =
        (parseFloat(parentCs.paddingTop) || 0) +
        (parseFloat(parentCs.paddingBottom) || 0);
      const parentGap = parseFloat(parentCs.rowGap || parentCs.gap) || 0;

      let otherSiblingsHeight = 0;
      let visibleSiblings = 0;
      for (const child of Array.from(parentEl.children) as HTMLElement[]) {
        const cCs = window.getComputedStyle(child);
        if (cCs.display === 'none') continue;
        visibleSiblings++;
        if (child === logPanelEl) continue;
        otherSiblingsHeight +=
          child.getBoundingClientRect().height +
          (parseFloat(cCs.marginTop) || 0) +
          (parseFloat(cCs.marginBottom) || 0);
      }
      const parentGapsTotal = Math.max(0, visibleSiblings - 1) * parentGap;
      const logPanelCs = window.getComputedStyle(logPanelEl);
      const logMarginY =
        (parseFloat(logPanelCs.marginTop) || 0) +
        (parseFloat(logPanelCs.marginBottom) || 0);
      const logBorderY =
        (parseFloat(logPanelCs.borderTopWidth) || 0) +
        (parseFloat(logPanelCs.borderBottomWidth) || 0);

      const maxInnerH = Math.floor(
        parentInnerH -
          parentPadY -
          otherSiblingsHeight -
          parentGapsTotal -
          logMarginY -
          logBorderY
      );
      return maxInnerH > 0 ? maxInnerH : null;
    };

    const filterChanged = prevFilterRef.current !== logFilter;
    const collapsedChanged = prevCollapsedRef.current !== logCollapsed;
    prevFilterRef.current = logFilter;
    prevCollapsedRef.current = logCollapsed;

    if (filterChanged || collapsedChanged) {
      isAtTopRef.current = true;
      readingAnchorRef.current = null;
      entriesEl.scrollTop = 0;
    }

    const prevNewestId = prevNewestLogIdRef.current;
    const hasNewTopLog =
      !filterChanged &&
      !collapsedChanged &&
      newestVisibleLogId > 0 &&
      newestVisibleLogId > prevNewestId;

    if (newestVisibleLogId > 0 || logs.length === 0) {
      prevNewestLogIdRef.current = newestVisibleLogId;
    }

    let releaseRafId: number | null = null;

    const recomputeLogSnap = (pinToTop: boolean, isNewTopEvent: boolean) => {
      suppressScrollTrackRef.current = true;
      const prevScrollTop = entriesEl.scrollTop;
      const savedAnchor = readingAnchorRef.current;

      // Reset before measuring natural heights without artificial clipping
      entriesEl.style.maxHeight = '';

      const panelInnerH = getPanelBudgetHeight();
      if (panelInnerH === null || panelInnerH <= 0) {
        if (pinToTop) {
          entriesEl.scrollTop = 0;
          readingAnchorRef.current = null;
        }
        prevScrollHeightRef.current = entriesEl.scrollHeight;
        suppressScrollTrackRef.current = false;
        return;
      }

      const logPanelCs = window.getComputedStyle(logPanelEl);
      const logPadY =
        (parseFloat(logPanelCs.paddingTop) || 0) +
        (parseFloat(logPanelCs.paddingBottom) || 0);
      const logPanelGap = parseFloat(logPanelCs.rowGap || logPanelCs.gap) || 0;

      let logOtherHeight = 0;
      let visibleLogChildren = 0;
      for (const child of Array.from(logPanelEl.children) as HTMLElement[]) {
        const cCs = window.getComputedStyle(child);
        if (cCs.display === 'none') continue;
        visibleLogChildren++;
        if (child === entriesEl) continue;
        logOtherHeight +=
          child.getBoundingClientRect().height +
          (parseFloat(cCs.marginTop) || 0) +
          (parseFloat(cCs.marginBottom) || 0);
      }
      const logGapsTotal = Math.max(0, visibleLogChildren - 1) * logPanelGap;

      const availableForEntries = Math.floor(
        panelInnerH - logPadY - logOtherHeight - logGapsTotal - 1
      );

      if (availableForEntries <= 0) {
        suppressScrollTrackRef.current = false;
        return;
      }

      const measureTopCumulative = () => {
        const items = Array.from(entriesEl.querySelectorAll<HTMLElement>('.log-item'));
        const totalCount = items.length;
        if (totalCount === 0) return { totalCount: 0, cumulative: [] as number[] };
        const entriesCs = window.getComputedStyle(entriesEl);
        const itemGap = parseFloat(entriesCs.rowGap || entriesCs.gap) || 6;
        const padTop = parseFloat(entriesCs.paddingTop) || 0;
        const padBottom = parseFloat(entriesCs.paddingBottom) || 0;
        let acc = padTop;
        const cumulative: number[] = [];
        for (let i = 0; i < totalCount; i++) {
          const h = items[i].getBoundingClientRect().height;
          acc += (i > 0 ? itemGap : 0) + h;
          cumulative.push(Math.ceil(acc + padBottom));
          if (acc + padBottom > availableForEntries + 80) break;
        }
        return { totalCount, cumulative };
      };

      const pickSnappedHeight = (cumulative: number[], budget: number) => {
        let snapped = 0;
        for (const ch of cumulative) {
          if (ch <= budget) {
            snapped = ch;
          } else {
            break;
          }
        }
        // Keep at least 1 complete log item visible (prefer as many complete items as fit)
        return snapped > 0 ? snapped : cumulative[0];
      };

      const first = measureTopCumulative();
      if (first.cumulative.length === 0) {
        suppressScrollTrackRef.current = false;
        return;
      }

      const lastMeasured = first.cumulative[first.cumulative.length - 1];
      const needsScroll =
        lastMeasured > availableForEntries || entriesEl.scrollHeight > availableForEntries + 1;
      if (needsScroll) {
        const widthBefore = entriesEl.clientWidth;
        entriesEl.style.maxHeight = `${pickSnappedHeight(first.cumulative, availableForEntries)}px`;

        // If enabling scroll narrowed clientWidth (scrollbar appeared) and wrapped text, re-snap once
        if (entriesEl.clientWidth !== widthBefore) {
          const second = measureTopCumulative();
          if (second.cumulative.length > 0) {
            entriesEl.style.maxHeight = `${pickSnappedHeight(second.cumulative, availableForEntries)}px`;
          }
        }
      }

      if (pinToTop) {
        entriesEl.scrollTop = 0;
        readingAnchorRef.current = null;
      } else {
        entriesEl.scrollTop = prevScrollTop;
        let anchored = false;
        if (savedAnchor) {
          const anchorEl = entriesEl.querySelector<HTMLElement>(
            `.log-item[data-log-id="${savedAnchor.id}"]`
          );
          if (anchorEl) {
            const entriesTop = entriesEl.getBoundingClientRect().top;
            const curOffset = anchorEl.getBoundingClientRect().top - entriesTop;
            const delta = curOffset - savedAnchor.offsetTop;
            if (Math.abs(delta) > 0.5) {
              entriesEl.scrollTop = Math.max(0, entriesEl.scrollTop + delta);
            }
            anchored = true;
          }
        }
        // Fallback if user scrolled just before onScroll fired (before readingAnchorRef was populated)
        if (!anchored && isNewTopEvent && prevScrollHeightRef.current > 0) {
          const heightDelta = entriesEl.scrollHeight - prevScrollHeightRef.current;
          if (heightDelta > 0) {
            entriesEl.scrollTop = Math.max(0, prevScrollTop + heightDelta);
          }
        }
      }

      prevScrollHeightRef.current = entriesEl.scrollHeight;

      if (releaseRafId !== null) window.cancelAnimationFrame(releaseRafId);
      releaseRafId = window.requestAnimationFrame(() => {
        releaseRafId = null;
        if (pinToTop && isNewTopEvent && !isTouchingLogRef.current && logEntriesRef.current) {
          logEntriesRef.current.scrollTop = 0;
        }
        suppressScrollTrackRef.current = false;
      });
    };

    // Determine whether user is at the top of the log or scrolled down reading older logs:
    // - If user scrolled back up to top (<= 16px), re-pin immediately even before onScroll fires.
    // - If isAtTopRef was true, only treat non-zero scrollTop as scrolling down if the user
    //   actually interacted within the last 250ms (prevents browser layout/anchor shifts on
    //   prepended nodes from ever falsely unpinning top-of-log).
    const liveAtTop = entriesEl.scrollTop <= TOP_THRESHOLD;
    const justInteracted = performance.now() - lastUserInputAtRef.current < 250;
    if (liveAtTop) {
      isAtTopRef.current = true;
    } else if (isAtTopRef.current && justInteracted) {
      isAtTopRef.current = false;
    }
    const shouldPinTop = isAtTopRef.current && !isTouchingLogRef.current;
    recomputeLogSnap(shouldPinTop, hasNewTopLog);

    let lastPanelW = logPanelEl.clientWidth;
    let lastPanelH = logPanelEl.clientHeight;
    let lastParentW = parentEl?.clientWidth ?? 0;
    let lastParentH = parentEl?.clientHeight ?? 0;

    const onWindowResize = () => {
      recomputeLogSnap(isAtTopRef.current && entriesEl.scrollTop <= TOP_THRESHOLD, false);
    };

    const onObservedResize = () => {
      if (logCollapsed) {
        if (!isConstrainedParent(parentEl)) return;
        const nextPW = parentEl.clientWidth;
        const nextPH = parentEl.clientHeight;
        if (Math.abs(nextPW - lastParentW) < 0.5 && Math.abs(nextPH - lastParentH) < 0.5) {
          return;
        }
        lastParentW = nextPW;
        lastParentH = nextPH;
        recomputeLogSnap(isAtTopRef.current && entriesEl.scrollTop <= TOP_THRESHOLD, false);
        return;
      }
      const nextW = logPanelEl.clientWidth;
      const nextH = logPanelEl.clientHeight;
      if (Math.abs(nextW - lastPanelW) < 0.5 && Math.abs(nextH - lastPanelH) < 0.5) {
        return;
      }
      lastPanelW = nextW;
      lastPanelH = nextH;
      recomputeLogSnap(isAtTopRef.current && entriesEl.scrollTop <= TOP_THRESHOLD, false);
    };

    const ro = new ResizeObserver(onObservedResize);
    ro.observe(logPanelEl);
    if (parentEl) ro.observe(parentEl);
    window.addEventListener('resize', onWindowResize);

    return () => {
      if (releaseRafId !== null) window.cancelAnimationFrame(releaseRafId);
      suppressScrollTrackRef.current = false;
      ro.disconnect();
      window.removeEventListener('resize', onWindowResize);
    };
  }, [visibleLogsSig, newestVisibleLogId, logCollapsed, logFilter, lang, logs.length]);

  const handleJumpToLatest = () => {
    isAtTopRef.current = true;
    readingAnchorRef.current = null;
    setIsScrolledDown(false);
    setReadUpToId(0);
    if (logEntriesRef.current) {
      suppressScrollTrackRef.current = true;
      logEntriesRef.current.scrollTop = 0;
      window.requestAnimationFrame(() => {
        suppressScrollTrackRef.current = false;
      });
    }
  };

  return (
    <aside
      ref={logPanelRef}
      className={`battle-log-panel game-log ${logCollapsed ? 'is-collapsed' : ''}`}
      aria-label={t.battleLog}
    >
      <div className="game-log-header">
        <div className="game-log-title-group">
          <ScrollText size={13} className="game-log-icon" aria-hidden="true" />
          <h4>{t.battleLog}</h4>
          {!logCollapsed && !isScrolledDown && (
            <span className="game-log-count" aria-hidden="true">
              {filteredLogs.length}
            </span>
          )}
        </div>
        <div className="game-log-actions">
          {!logCollapsed && isScrolledDown && (
            <button
              type="button"
              className={`log-jump-top-btn ${unreadCount > 0 ? 'has-unread' : ''}`}
              onClick={handleJumpToLatest}
              title={t.jumpToLatest}
              aria-label={t.jumpToLatest}
            >
              <ArrowUp size={13} />
              {unreadCount > 0 && <span>{unreadCount > 99 ? '99+' : unreadCount}</span>}
            </button>
          )}
          <button
            type="button"
            className="log-toggle-btn"
            onClick={handleToggleCollapse}
          >
            {logCollapsed ? (
              <>
                <ChevronDown size={14} /> {t.expandLog} ({logs.length})
              </>
            ) : (
              <>
                <ChevronUp size={14} /> {t.collapseLog}
              </>
            )}
          </button>
        </div>
      </div>

      {!logCollapsed && (
        <div className="log-filter-row" role="tablist" aria-label={t.battleLog}>
          <button
            type="button"
            role="tab"
            aria-selected={logFilter === 'all'}
            className={`log-filter-chip ${logFilter === 'all' ? 'active' : ''}`}
            onClick={() => handleSelectFilter('all')}
          >
            {t.logFilterAll}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={logFilter === 'combat'}
            className={`log-filter-chip ${logFilter === 'combat' ? 'active' : ''}`}
            onClick={() => handleSelectFilter('combat')}
          >
            {t.logFilterCombat}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={logFilter === 'cards'}
            className={`log-filter-chip ${logFilter === 'cards' ? 'active' : ''}`}
            onClick={() => handleSelectFilter('cards')}
          >
            {t.logFilterCards}
          </button>
        </div>
      )}

      <div ref={logEntriesRef} className="log-entries">
        {visibleLogs.length === 0 ? (
          <div className="log-empty-hint">{t.noMatchingLogs}</div>
        ) : (
          visibleLogs.map((entry, idx) => (
            <div
              key={entry.id}
              data-log-id={entry.id}
              className={`log-item log-${entry.tone} ${logCollapsed && idx === 0 ? 'log-latest-animate' : ''}`}
            >
              <span className="log-turn">[T{entry.turn}]</span>{' '}
              {renderLogText(entry.text, lang, (card) =>
                onZoomImage(
                  `/assets/cards/${card.id}.webp`,
                  card.name,
                  getCardDesc(card.id, card.description, lang)
                )
              )}
            </div>
          ))
        )}
      </div>
    </aside>
  );
};
