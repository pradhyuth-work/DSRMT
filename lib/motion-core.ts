/* Motion polish for elements the app already has. Uses the Web Animations API only:
   it never adds, removes or restyles elements, never calls the server and never touches data.
   Does nothing when the device asks for reduced motion. */

export interface MotionConfig {
  alerts: string;              // success / error / warning messages
  isError: (el: Element) => boolean;
  isSuccess: (el: Element) => boolean;
  popovers: string;            // dropdowns and pickers
  menus: string;               // the phone menu panel
  expands: string;             // rows / panels that open in place
  figures?: string;            // headline numbers
  navActive?: string;          // attribute selector of the current tab
  toast?: { selector: string; life: number };
}

const OUT = "cubic-bezier(0.23, 1, 0.32, 1)";

export function startMotion(cfg: MotionConfig): () => void {
  const noop = () => {};
  document.addEventListener("touchstart", noop, { passive: true }); // lets iPhones show :active presses
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return () => document.removeEventListener("touchstart", noop);
  }

  const play = (el: Element, frames: Keyframe[], duration: number, extra: KeyframeAnimationOptions = {}) =>
    el.animate(frames, { duration, easing: OUT, ...extra });

  // The button last tapped, so a success message can confirm on it.
  let tapped: HTMLElement | null = null;
  let tappedAt = 0;
  const onClick = (e: Event) => {
    const b = (e.target as Element).closest?.("button");
    if (b) { tapped = b as HTMLElement; tappedAt = Date.now(); }
  };
  document.addEventListener("click", onClick, true);

  const confirmPulse = () => {
    if (!tapped || !tapped.isConnected || Date.now() - tappedAt > 8000) return;
    play(tapped, [{ transform: "scale(1)", filter: "brightness(1)" }, { transform: "scale(1.04)", filter: "brightness(1.25)" }, { transform: "scale(1)", filter: "brightness(1)" }], 320);
    tapped = null;
  };

  const drawIcon = (root: Element) => {
    root.querySelectorAll<SVGGeometryElement>("svg path, svg polyline, svg circle").forEach((p) => {
      const n = p.getTotalLength?.();
      if (!n) return;
      play(p, [{ strokeDasharray: `${n}`, strokeDashoffset: `${n}` }, { strokeDasharray: `${n}`, strokeDashoffset: "0" }], 420, { delay: 80, fill: "backwards" });
    });
  };

  const message = (el: Element) => {
    if (cfg.isError(el)) {
      play(el, [{ transform: "translateX(0)" }, { transform: "translateX(-7px)" }, { transform: "translateX(6px)" }, { transform: "translateX(-4px)" }, { transform: "translateX(2px)" }, { transform: "translateX(0)" }], 360);
      return;
    }
    play(el, [{ opacity: 0, transform: "translateY(6px) scale(.98)" }, { opacity: 1, transform: "none" }], 220);
    if (cfg.isSuccess(el)) { drawIcon(el); confirmPulse(); }
  };

  const dialog = (el: HTMLElement) => {
    const back = el.parentElement;
    if (back && getComputedStyle(back).position === "fixed" && back.offsetHeight >= window.innerHeight - 2) {
      // Stage the focus: the page dims first, then the sheet arrives.
      play(back, [{ opacity: 0 }, { opacity: 1 }], 180, { easing: "ease-out" });
      const phone = window.matchMedia("(max-width: 639px)").matches;
      play(el, phone
        ? [{ transform: "translateY(100%)" }, { transform: "translateY(0)" }]
        : [{ opacity: 0, transform: "scale(.96)" }, { opacity: 1, transform: "scale(1)" }],
        phone ? 320 : 220, { easing: phone ? "cubic-bezier(0.32, 0.72, 0, 1)" : OUT });
    } else popover(el);
  };

  const popover = (el: HTMLElement) => {
    // Grow out of the control it belongs to: from the bottom edge when it opens upward.
    const above = !!el.style.bottom && !el.style.top;
    el.style.transformOrigin = above ? "bottom center" : "top center";
    play(el, [{ opacity: 0, transform: "scale(.95)" }, { opacity: 1, transform: "scale(1)" }], 160);
  };

  const menu = (el: Element) => {
    play(el, [{ clipPath: "inset(0 0 100% 0)" }, { clipPath: "inset(0 0 0 0)" }], 240);
    el.querySelectorAll("button, a").forEach((item, i) =>
      play(item, [{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }], 200, { delay: Math.min(i, 8) * 25, fill: "backwards" }));
  };

  const expand = (el: Element) =>
    play(el, [{ clipPath: "inset(0 0 100% 0)", opacity: 0.4 }, { clipPath: "inset(0 0 0 0)", opacity: 1 }], 240);

  const loading = new WeakSet<Element>();
  const shimmer = (el: Element) => {
    if (loading.has(el) || !/^\s*(Loading|Reading)[^]*…\s*$/.test(el.textContent || "") || (el.textContent || "").length > 90) return;
    loading.add(el);
    play(el, [{ opacity: 1 }, { opacity: 0.45 }, { opacity: 1 }], 1200, { iterations: Infinity, easing: "ease-in-out" });
  };

  const toast = (el: Element) => {
    if (!cfg.toast) return;
    play(el, [{ opacity: 0, transform: "translateY(100%)" }, { opacity: 1, transform: "none" }], 260);
    play(el, [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(40%)" }], 220, { delay: cfg.toast.life - 230, fill: "forwards" });
    if (!el.classList.contains("error")) confirmPulse();
  };

  const each = (root: Element, sel: string, fn: (el: HTMLElement) => void) => {
    if (root.matches(sel)) fn(root as HTMLElement);
    root.querySelectorAll<HTMLElement>(sel).forEach(fn);
  };

  const appeared = (el: Element) => {
    if (el.closest(".invoice-sheet")) return;
    each(el, cfg.alerts, message);
    each(el, '[role="dialog"]', dialog);
    each(el, cfg.popovers, popover);
    each(el, cfg.menus, menu);
    each(el, cfg.expands, expand);
    if (cfg.toast) each(el, cfg.toast.selector, toast);
    each(el, "p, td, span, div, h3", (n) => { if (n.childElementCount <= 1) shimmer(n); });
  };

  const observer = new MutationObserver((records) => {
    const swapped = new Set<Element>();
    const figures = new Set<Element>();
    for (const r of records) {
      const target = (r.target.nodeType === 1 ? r.target : r.target.parentElement) as Element | null;
      if (!target) continue;
      if (r.type === "attributes") {
        if (r.attributeName === "hidden") {
          if (r.oldValue !== null && !(target as HTMLElement).hidden) {
            appeared(target);
            const icon = target.querySelector(".status-icon.success");
            if (icon) drawIcon(icon);
          }
        } else if (cfg.navActive && target.matches(cfg.navActive)) {
          play(target, [{ clipPath: "inset(0 50% 0 50% round 14px)" }, { clipPath: "inset(0 0 0 0 round 14px)" }], 260);
        }
        continue;
      }
      // Skeleton / "Loading…" handoff: what replaces it fades in.
      const removedLoader = Array.from(r.removedNodes).some((n) => n.nodeType === 1 && /Loading…/.test(n.textContent || "") && (n.textContent || "").length < 90);
      r.addedNodes.forEach((n) => {
        if (n.nodeType !== 1) return;
        const el = n as Element;
        appeared(el);
        if (removedLoader) play(el, [{ opacity: 0, filter: "blur(4px)" }, { opacity: 1, filter: "blur(0px)" }], 280);
        // Icon swap (icon <-> spinner) crossfades with a little blur.
        if (el.tagName === "svg" && target.closest("button")) play(el, [{ opacity: 0, filter: "blur(3px)", scale: "0.6" }, { opacity: 1, filter: "blur(0px)", scale: "1" }], 180);
      });
      const button = target.closest("button");
      if (button && (r.type === "characterData" || Array.from(r.addedNodes).some((n) => n.nodeType === 3))) swapped.add(button);
      const figure = cfg.figures ? target.closest(cfg.figures) : null;
      if (figure) figures.add(figure);
    }
    swapped.forEach((b) => play(b, [{ filter: "blur(2px)", opacity: 0.65 }, { filter: "blur(0px)", opacity: 1 }], 200, { easing: "ease" }));
    figures.forEach((f) => play(f, [{ opacity: 0, transform: "translateY(35%)", filter: "blur(2px)" }, { opacity: 1, transform: "none", filter: "blur(0px)" }], 280));
  });

  observer.observe(document.body, {
    subtree: true, childList: true, characterData: true,
    attributes: true, attributeOldValue: true, attributeFilter: ["hidden", "aria-current", "data-active"],
  });

  // <details> blocks open in place.
  const onToggle = (e: Event) => {
    const d = e.target as HTMLDetailsElement;
    if (d.tagName !== "DETAILS" || !d.open) return;
    Array.from(d.children).forEach((c) => { if (c.tagName !== "SUMMARY") expand(c); });
  };
  document.addEventListener("toggle", onToggle, true);

  return () => {
    observer.disconnect();
    document.removeEventListener("touchstart", noop);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("toggle", onToggle, true);
  };
}
