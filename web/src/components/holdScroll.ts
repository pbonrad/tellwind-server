/**
 * Before a panel's content is swapped (another tab): keeps the panel just high enough that the page doesn't move under
 * the pointer. Scrolled down, a shorter tab ended the page earlier and the browser pulled it back, the tabs with it, by
 * up to 200 px (UX review U8). Only what the present scroll position needs, worked out afresh on each switch, so no more
 * empty room than that stays, and none at the top. It also covers the moment the new content is still loading.
 */
export function holdScroll(panel: HTMLElement | null): void {
  if (!panel) return
  const box = scrollerOf(panel)
  // what may go before the view would have to move
  const spare = Math.max(0, box.scrollHeight - box.clientHeight - box.scrollTop)
  const needed = box.scrollTop > 0 ? panel.offsetHeight - spare : 0
  panel.style.minHeight = needed > 0 ? `${Math.ceil(needed)}px` : ''
}

/** The box that scrolls the panel: the side panel on wide screens, the page on phones. */
function scrollerOf(el: HTMLElement): Element {
  for (let box = el.parentElement; box; box = box.parentElement) {
    if (box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY)) return box
  }
  return document.scrollingElement ?? document.documentElement
}
