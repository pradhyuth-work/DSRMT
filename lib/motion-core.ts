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
  glides?: { group: string; on: string }[]; // two-way / segmented toggles whose pill slides
  magnetic?: string;                        // main buttons that lean toward the finger or pointer
  loaders?: string;                         // loading blocks that hide (rather than unmount) when done
}

const OUT = "cubic-bezier(0.23, 1, 0.32, 1)";

export function startMotion(cfg: MotionConfig): () => void {
  const noop = () => {};
  document.addEventListener("touchstart", noop, { passive: true }); // lets iPhones show :active presses
  // Gliding pill: only measures the pressed option; CSS draws and moves the pill.
  let frame = 0;
  const place = () => {
    frame = 0;
    (cfg.glides || []).forEach(({ group, on }) => {
      document.querySelectorAll<HTMLElement>(group).forEach((g) => {
        const a = g.querySelector<HTMLElement>(on);
        if (!a || !a.offsetWidth) return;
        // The group must be the reference box before measuring, or the offsets are relative to the panel around it.
        if (getComputedStyle(g).position === "static") g.style.position = "relative";
        const next = `${a.offsetLeft}px|${a.offsetTop}px|${a.offsetWidth}px|${a.offsetHeight}px`;
        if (g.dataset.glide === next) return;
        const [x, y, w, h] = next.split("|");
        g.style.setProperty("--gx", x); g.style.setProperty("--gy", y);
        g.style.setProperty("--gw", w); g.style.setProperty("--gh", h);
        g.dataset.glide = next;
      });
    });
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(place); };
  const glideWatch = new MutationObserver(schedule);
  glideWatch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-pressed", "class", "hidden"] });
  window.addEventListener("resize", schedule);
  document.fonts?.ready.then(schedule);
  schedule();
  const stopGlide = () => { glideWatch.disconnect(); window.removeEventListener("resize", schedule); cancelAnimationFrame(frame); };

  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    return () => { stopGlide(); document.removeEventListener("touchstart", noop); };
  }

  // Magnetic main buttons: lean toward the finger on a tap, follow a mouse while over them.
  const magnet = (e: Event) => (cfg.magnetic ? (e.target as Element).closest?.<HTMLButtonElement>(cfg.magnetic) : null);
  const pull = (b: Element, e: PointerEvent) => {
    const r = b.getBoundingClientRect();
    const part = (v: number) => Math.max(-1, Math.min(1, v));
    return `${(part((e.clientX - r.left - r.width / 2) / (r.width / 2)) * 6).toFixed(1)}px ${(part((e.clientY - r.top - r.height / 2) / (r.height / 2)) * 4).toFixed(1)}px`;
  };
  const held = new WeakMap<Element, Animation>();
  const hold = (b: Element, to: string) => {
    const next = b.animate([{ translate: to }], { duration: 160, easing: OUT, fill: "forwards" });
    held.get(b)?.cancel();
    held.set(b, next);
  };
  const onDown = (e: PointerEvent) => {
    const b = magnet(e);
    if (!b || b.disabled || e.pointerType === "mouse") return;
    play(b, [{ translate: "0px 0px" }, { translate: pull(b, e), offset: 0.35 }, { translate: "0px 0px" }], 380);
  };
  const onMove = (e: PointerEvent) => {
    const b = e.pointerType === "mouse" ? magnet(e) : null;
    if (b && !b.disabled) hold(b, pull(b, e));
  };
  const onOut = (e: PointerEvent) => {
    const b = magnet(e);
    if (b && held.has(b) && !b.contains(e.relatedTarget as Node | null)) hold(b, "0px 0px");
  };
  document.addEventListener("pointerdown", onDown, { passive: true });
  document.addEventListener("pointermove", onMove, { passive: true });
  document.addEventListener("pointerout", onOut, { passive: true });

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
  };

  const observer = new MutationObserver((records) => {
    const swapped = new Set<Element>();
    const figures = new Set<Element>();
    for (const r of records) {
      const target = (r.target.nodeType === 1 ? r.target : r.target.parentElement) as Element | null;
      if (!target) continue;
      if (r.type === "attributes") {
        if (r.attributeName === "hidden") {
          // Skeleton handoff for loaders that are hidden when the data lands.
          if (cfg.loaders && r.oldValue === null && (target as HTMLElement).hidden && target.matches(cfg.loaders)) {
            for (let n = target.nextElementSibling; n; n = n.nextElementSibling) {
              if (!(n as HTMLElement).hidden) play(n, [{ opacity: 0, filter: "blur(4px)" }, { opacity: 1, filter: "blur(0px)" }], 280);
            }
          }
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
    stopGlide();
    document.removeEventListener("pointerdown", onDown);
    document.removeEventListener("pointermove", onMove);
    document.removeEventListener("pointerout", onOut);
    observer.disconnect();
    document.removeEventListener("touchstart", noop);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("toggle", onToggle, true);
  };
}
