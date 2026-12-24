const clamp = (v: number, min = 0, max = 1) => Math.min(max, Math.max(min, v));

const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

const initThirdEyeMotion = () => {
    if (document.documentElement.dataset.weMotionInit) return;
    document.documentElement.dataset.weMotionInit = "true";

    const nav = document.querySelector<HTMLElement>("[data-site-nav]");
    const scrubContainers = Array.from(document.querySelectorAll<HTMLElement>("[data-scroll-words]"));
    const revealEls = Array.from(document.querySelectorAll<HTMLElement>("[data-animate]"));
    const perspectiveStages = Array.from(document.querySelectorAll<HTMLElement>("[data-stage-3d]"));

    // 1. Scroll Reveal Observer (unclipped containers only — reliable in every browser)
    // Content is visible by default. `we-motion-ready` is what lets CSS hide it, so it is only
    // added once the observer is running, after everything already on screen is marked revealed.
    if (reducedMotion.matches || !("IntersectionObserver" in window)) {
        revealEls.forEach((el) => el.classList.add("is-in"));
    } else {
        const io = new IntersectionObserver((entries) => {
            entries.forEach((entry) => {
                if (!entry.isIntersecting) return;
                const el = entry.target as HTMLElement;
                const delay = Number(el.dataset.delay ?? 0);
                if (delay > 0) el.style.transitionDelay = `${delay}ms`;
                el.classList.add("is-in");
                io.unobserve(el);
            });
        }, { threshold: 0.08, rootMargin: "0px 0px -4% 0px" });

        const foldY = window.innerHeight;
        const onScreen = revealEls.filter((el) => el.getBoundingClientRect().top < foldY);
        onScreen.forEach((el) => el.classList.add("is-in"));
        revealEls.forEach((el) => {
            if (!el.classList.contains("is-in")) io.observe(el);
        });
        document.documentElement.classList.add("we-motion-ready");
    }

    // 2. Hero Kinetic Word Cycler, paused and resumed by the slideshow's own Pause button
    const cycler = document.querySelector<HTMLElement>("[data-word-cycler]");
    if (cycler && !reducedMotion.matches) {
        const items = Array.from(cycler.querySelectorAll<HTMLElement>(".we-word-slot__item"));
        if (items.length > 1) {
            const pauseBtn = cycler.closest("[data-shared-slideshow]")?.querySelector<HTMLButtonElement>("[data-pause]");
            let idx = 0;
            let cycleTimer = 0;
            const advance = () => {
                const prev = items[idx];
                idx = (idx + 1) % items.length;
                const next = items[idx];
                prev.classList.remove("is-active");
                prev.classList.add("is-leaving");
                next.classList.remove("is-leaving");
                next.classList.add("is-active");
                window.setTimeout(() => prev.classList.remove("is-leaving"), 620);
            };
            const syncCycler = () => {
                window.clearInterval(cycleTimer);
                const paused = reducedMotion.matches || pauseBtn?.getAttribute("aria-pressed") === "true";
                cycleTimer = paused ? 0 : window.setInterval(advance, 3400);
            };
            if (pauseBtn) {
                new MutationObserver(syncCycler).observe(pauseBtn, { attributes: true, attributeFilter: ["aria-pressed"] });
            }
            reducedMotion.addEventListener("change", syncCycler);
            syncCycler();
        }
    }

    // 3. Zero-Thrash Scroll Progress + Word-by-Word Lit Manifesto + Desktop 3D Stage
    const progressEl = document.querySelector<HTMLElement>(".we-progress");
    const isMobileViewport = () => window.innerWidth <= 900;
    let cachedVh = Math.max(window.innerHeight, 1);
    let cachedMaxScroll = Math.max(document.documentElement.scrollHeight - cachedVh, 1);
    let isScrolling = false;
    let scrollIdleTimer = 0;
    let lastScrolledState = false;
    const motesLoops: Array<{ start: () => void; stop: () => void }> = [];

    const scrubMeta = scrubContainers.map((box) => ({
        box,
        words: Array.from(box.querySelectorAll<HTMLElement>(".we-scrub-word")),
        prevLit: -1,
    }));

    const measureDoc = () => {
        cachedVh = Math.max(window.innerHeight, 1);
        cachedMaxScroll = Math.max(document.documentElement.scrollHeight - cachedVh, 1);
    };

    let rafId = 0;
    const onScroll = () => {
        rafId = 0;
        const y = window.scrollY;
        const p = clamp(y / cachedMaxScroll);

        if (progressEl) {
            progressEl.style.transform = `scaleX(${p.toFixed(4)})`;
        }

        const scrolled = y > 24;
        if (nav && scrolled !== lastScrolledState) {
            lastScrolledState = scrolled;
            nav.classList.toggle("is-scrolled", scrolled);
        }

        for (const item of scrubMeta) {
            if (!item.words.length) continue;
            const rect = item.box.getBoundingClientRect();
            if (rect.bottom < -80 || rect.top > cachedVh + 80) continue;
            const progress = reducedMotion.matches
                ? 1
                : clamp((cachedVh * 0.9 - rect.top) / (cachedVh * 0.62), 0.2, 1);
            const litCount = Math.ceil(progress * item.words.length);
            if (litCount !== item.prevLit) {
                item.prevLit = litCount;
                for (let i = 0; i < item.words.length; i++) {
                    item.words[i].classList.toggle("is-lit", i < litCount);
                }
            }
        }

        if (!reducedMotion.matches && !isMobileViewport()) {
            for (const stage of perspectiveStages) {
                const rect = stage.getBoundingClientRect();
                if (rect.bottom < -120 || rect.top > cachedVh + 120) continue;
                const center = (rect.top + rect.height * 0.5 - cachedVh * 0.5) / cachedVh;
                stage.style.setProperty("--sp", clamp(center, -1, 1).toFixed(3));
            }
        }
    };

    const scheduleScroll = () => {
        if (isMobileViewport()) {
            if (!isScrolling) {
                isScrolling = true;
                motesLoops.forEach((loop) => loop.stop());
            }
            window.clearTimeout(scrollIdleTimer);
            scrollIdleTimer = window.setTimeout(() => {
                isScrolling = false;
                motesLoops.forEach((loop) => loop.start());
            }, 140);
        }
        if (!rafId) rafId = requestAnimationFrame(onScroll);
    };
    window.addEventListener("scroll", scheduleScroll, { passive: true });
    window.addEventListener("resize", () => { measureDoc(); scheduleScroll(); }, { passive: true });
    window.addEventListener("load", measureDoc, { once: true });
    // Late images, fonts and filtered lists change the page height without a resize event
    if ("ResizeObserver" in window) new ResizeObserver(measureDoc).observe(document.body);
    measureDoc();
    onScroll();

    // 4. Universal Sliding-Pill Segmented Track Engine
    const initSlidingTrack = (track: HTMLElement, onSelect: (btn: HTMLButtonElement) => void) => {
        const slider = track.querySelector<HTMLElement>(".we-seg-slider");
        const btns = Array.from(track.querySelectorAll<HTMLButtonElement>(".we-seg-btn"));
        if (!slider || btns.length === 0) return;

        const place = (active: HTMLButtonElement) => {
            slider.style.width = `${active.offsetWidth}px`;
            slider.style.transform = `translate3d(${active.offsetLeft}px, 0, 0)`;
        };

        const sync = () => {
            const active = btns.find((b) => b.classList.contains("is-active")) ?? btns[0];
            if (active) place(active);
        };

        btns.forEach((btn) => {
            btn.addEventListener("click", () => {
                btns.forEach((b) => {
                    const isActive = b === btn;
                    b.classList.toggle("is-active", isActive);
                    b.setAttribute("aria-pressed", String(isActive));
                });
                place(btn);
                onSelect(btn);
            });
        });

        sync();
        window.addEventListener("resize", sync, { passive: true });
        document.fonts?.ready.then(sync);
    };

    // 4a. Sisterhood Moment Scrubber (Worship / The Word / Fellowship)
    const momentTile = document.querySelector<HTMLElement>("[data-moment-tile]");
    const momentTrack = momentTile?.querySelector<HTMLElement>("[data-moment-track]");
    if (momentTile && momentTrack) {
        const MOMENTS: Record<string, { h3: string; p: string; idx: number }> = {
            worship: {
                h3: "Lifting our voices <em>together.</em>",
                p: "Unrushed worship, prayer at the altar, and space to meet God together.",
                idx: 0,
            },
            word: {
                h3: "Grounded in <em>Scripture.</em>",
                p: "Honest biblical teaching, panel conversations, and table discussions built for everyday life.",
                idx: 1,
            },
            fellowship: {
                h3: "Real friendship across <em>every season.</em>",
                p: "Shared meals, encouragement, and a Sisters Circle every quarter, with sisters who walk with you long after Sunday ends.",
                idx: 2,
            },
        };
        const imgs = Array.from(momentTile.querySelectorAll<HTMLImageElement>("[data-moment-img]"));
        const h3El = momentTile.querySelector<HTMLElement>("[data-moment-h3]");
        const pEl = momentTile.querySelector<HTMLElement>("[data-moment-p]");

        initSlidingTrack(momentTrack, (btn) => {
            const key = btn.dataset.momentKey ?? "worship";
            const m = MOMENTS[key];
            if (!m) return;
            imgs.forEach((img, i) => img.classList.toggle("is-active", i === m.idx));
            if (h3El) h3El.innerHTML = m.h3;
            if (pEl) pEl.textContent = m.p;
        });
    }

    // 4b. 2026 Conference Cinema Stage Switcher (Balance Living style)
    const cinemaRoot = document.querySelector<HTMLElement>("[data-cinema-stage]");
    const cinemaTrack = cinemaRoot?.querySelector<HTMLElement>("[data-cinema-track]");
    if (cinemaRoot && cinemaTrack) {
        const layers = Array.from(cinemaRoot.querySelectorAll<HTMLElement>("[data-cinema-layer]"));
        const captionEl = cinemaRoot.querySelector<HTMLElement>("[data-cinema-caption]");
        const CAPTIONS = [
            "01 · Rooted in the Word — Day One Panel Conversation",
            "02 · Worshipping Together — Day Two Stage Ministration",
            "03 · Room for One Another — Fellowship Around the Table",
        ];

        initSlidingTrack(cinemaTrack, (btn) => {
            const idx = Number(btn.dataset.cinemaIdx ?? 0);
            layers.forEach((layer, i) => layer.classList.toggle("is-on", i === idx));
            if (captionEl && CAPTIONS[idx]) captionEl.textContent = CAPTIONS[idx];
        });
    }

    // 4c. Conference 2025 Schedule Day Filter
    const schedTrack = document.querySelector<HTMLElement>("[data-schedule-filter]");
    const schedList = document.querySelector<HTMLElement>("[data-schedule-list]");
    if (schedTrack && schedList) {
        const rows = Array.from(schedList.querySelectorAll<HTMLElement>("[data-schedule-day]"));
        initSlidingTrack(schedTrack, (btn) => {
            const day = btn.dataset.dayFilter ?? "All";
            rows.forEach((row) => {
                row.hidden = !(day === "All" || row.dataset.scheduleDay === day);
            });
        });
    }

    // 5. Tap-to-Pray Rose-Orchid Ripple Canvas (0% GPU/CPU when idle!)
    const prayerTile = document.querySelector<HTMLElement>("[data-prayer-tile]");
    const prayCanvas = prayerTile?.querySelector<HTMLCanvasElement>("[data-prayer-canvas]");
    const prayCountEl = prayerTile?.querySelector<HTMLElement>("[data-pray-count]");
    const tapPrayBtn = prayerTile?.querySelector<HTMLButtonElement>("[data-tap-pray]");
    let spawnCenterRipple: (() => void) | undefined;
    let taps = 0;

    // The counter is feedback, not decoration, so it also works with reduced motion
    tapPrayBtn?.addEventListener("click", () => {
        taps += 1;
        if (prayCountEl) {
            prayCountEl.hidden = false;
            prayCountEl.textContent = taps === 1 ? "Praying with you" : `Amen · ${taps}`;
        }
        spawnCenterRipple?.();
    });

    if (prayerTile && prayCanvas && !reducedMotion.matches) {
        const ctx = prayCanvas.getContext("2d");
        let pw = 0;
        let ph = 0;
        let prayRaf = 0;
        const ripples: Array<{ x: number; y: number; r: number; maxR: number; a: number; hue: string }> = [];

        const resize = () => {
            const rect = prayCanvas.getBoundingClientRect();
            const dpr = isMobileViewport() ? 1 : Math.min(window.devicePixelRatio || 1, 2);
            pw = rect.width;
            ph = rect.height;
            prayCanvas.width = Math.max(1, Math.floor(pw * dpr));
            prayCanvas.height = Math.max(1, Math.floor(ph * dpr));
            ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
        };
        resize();
        window.addEventListener("resize", resize, { passive: true });

        const draw = () => {
            prayRaf = 0;
            if (!ctx || pw <= 0 || ph <= 0) return;
            ctx.clearRect(0, 0, pw, ph);
            for (let i = ripples.length - 1; i >= 0; i--) {
                const rp = ripples[i];
                rp.r += 3.1;
                rp.a *= 0.962;
                if (rp.a < 0.015 || rp.r > rp.maxR) {
                    ripples.splice(i, 1);
                    continue;
                }
                ctx.strokeStyle = `rgba(${rp.hue}, ${rp.a.toFixed(3)})`;
                ctx.lineWidth = 2;
                ctx.beginPath();
                ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
                ctx.stroke();
            }
            if (ripples.length > 0) {
                prayRaf = requestAnimationFrame(draw);
            }
        };

        const spawn = (x: number, y: number) => {
            ripples.push({ x, y, r: 8, maxR: Math.max(pw, ph) * 0.62, a: 0.78, hue: "246, 196, 220" });
            ripples.push({ x, y, r: 2, maxR: Math.max(pw, ph) * 0.42, a: 0.56, hue: "215, 55, 130" });
            if (!prayRaf) prayRaf = requestAnimationFrame(draw);
        };

        spawnCenterRipple = () => spawn(pw * 0.5, ph * 0.5);

        prayerTile.addEventListener("click", (e) => {
            if ((e.target as Element | null)?.closest("a, button")) return;
            const rect = prayCanvas.getBoundingClientRect();
            spawn(e.clientX - rect.left, e.clientY - rect.top);
        });
    }

    // 6. Gentle Luminous Drifting Motes Canvas (stops rAF off-screen, pauses during mobile scroll)
    const initMotesCanvas = (canvas: HTMLCanvasElement, count: number, palette: string[]) => {
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        let w = 0;
        let h = 0;
        let visible = !("IntersectionObserver" in window);
        let motesRaf = 0;

        const resize = () => {
            const rect = canvas.getBoundingClientRect();
            const dpr = isMobileViewport() ? 1 : Math.min(window.devicePixelRatio || 1, 2);
            w = rect.width;
            h = rect.height;
            canvas.width = Math.max(1, Math.floor(w * dpr));
            canvas.height = Math.max(1, Math.floor(h * dpr));
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        };
        resize();
        window.addEventListener("resize", resize, { passive: true });

        const actualCount = isMobileViewport() ? Math.max(10, Math.round(count * 0.5)) : count;
        const motes = Array.from({ length: actualCount }, () => ({
            x: Math.random() * (w || 1200),
            y: Math.random() * (h || 700),
            r: 1.2 + Math.random() * 2.6,
            vx: (Math.random() - 0.5) * 0.18,
            vy: -0.12 - Math.random() * 0.24,
            phase: Math.random() * Math.PI * 2,
            color: palette[Math.floor(Math.random() * palette.length)],
        }));

        const tick = (t: number) => {
            if (w > 0 && h > 0) {
                ctx.clearRect(0, 0, w, h);
                for (const m of motes) {
                    m.x += m.vx + Math.sin(t * 0.0005 + m.phase) * 0.1;
                    m.y += m.vy;
                    if (m.y < -12) { m.y = h + 12; m.x = Math.random() * w; }
                    if (m.x < -12) m.x = w + 12;
                    if (m.x > w + 12) m.x = -12;
                    const alpha = 0.22 + 0.32 * (0.5 + 0.5 * Math.sin(t * 0.0014 + m.phase));
                    ctx.fillStyle = `rgba(${m.color}, ${alpha.toFixed(3)})`;
                    ctx.beginPath();
                    ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
                    ctx.fill();
                }
            }
            motesRaf = requestAnimationFrame(tick);
        };

        // The loop only exists while the canvas is on screen and the page is not scrolling
        const stop = () => {
            cancelAnimationFrame(motesRaf);
            motesRaf = 0;
        };
        const start = () => {
            if (visible && !isScrolling && !motesRaf) motesRaf = requestAnimationFrame(tick);
        };
        motesLoops.push({ start, stop });

        if ("IntersectionObserver" in window) {
            const vis = new IntersectionObserver((entries) => {
                visible = entries.at(-1)?.isIntersecting ?? false;
                if (visible) start();
                else stop();
            }, { threshold: 0.02 });
            vis.observe(canvas);
        } else {
            start();
        }
    };

    if (!reducedMotion.matches) {
        document.querySelectorAll<HTMLCanvasElement>("[data-hero-motes]").forEach((c) =>
            initMotesCanvas(c, 26, ["246, 196, 220", "229, 216, 238", "255, 255, 255"]),
        );
        document.querySelectorAll<HTMLCanvasElement>("[data-finale-canvas]").forEach((c) =>
            initMotesCanvas(c, 22, ["246, 196, 220", "215, 55, 130", "229, 216, 238"]),
        );
    }

    // 7. Fine-Pointer Sea-Glass Spring Physics (Magnetic CTAs, 3D Tilt, Sheen & Spotlight)
    if (!reducedMotion.matches) {
        const makeSpring2D = (
            stiffness: number,
            damping: number,
            onFrame: (x: number, y: number) => void,
            onRest?: () => void,
        ) => {
            let x = 0, y = 0, vx = 0, vy = 0, tx = 0, ty = 0;
            let raf = 0;
            const step = () => {
                vx = (vx + (tx - x) * stiffness) * damping;
                vy = (vy + (ty - y) * stiffness) * damping;
                x += vx;
                y += vy;
                if (
                    Math.abs(tx - x) < 0.01 &&
                    Math.abs(ty - y) < 0.01 &&
                    Math.abs(vx) < 0.01 &&
                    Math.abs(vy) < 0.01
                ) {
                    x = tx;
                    y = ty;
                    vx = 0;
                    vy = 0;
                    onFrame(x, y);
                    raf = 0;
                    if (tx === 0 && ty === 0) onRest?.();
                    return;
                }
                onFrame(x, y);
                raf = requestAnimationFrame(step);
            };
            return {
                setTarget(nx: number, ny: number) {
                    tx = nx;
                    ty = ny;
                    if (!raf) raf = requestAnimationFrame(step);
                },
            };
        };

        document.querySelectorAll<HTMLElement>("[data-magnetic]").forEach((el) => {
            const spring = makeSpring2D(
                0.17,
                0.73,
                (x, y) => {
                    el.style.setProperty("--mx", `${x.toFixed(2)}px`);
                    el.style.setProperty("--my", `${y.toFixed(2)}px`);
                },
                () => {
                    el.style.removeProperty("--mx");
                    el.style.removeProperty("--my");
                },
            );
            el.addEventListener("pointermove", (e) => {
                if (e.pointerType !== "mouse") return;
                const r = el.getBoundingClientRect();
                const x = (e.clientX - r.left) / r.width - 0.5;
                const y = (e.clientY - r.top) / r.height - 0.5;
                spring.setTarget(x * 8, y * 5.5);
            });
            el.addEventListener("pointerleave", () => {
                spring.setTarget(0, 0);
            });
        });

        document.querySelectorAll<HTMLElement>("[data-spotlight]").forEach((el) => {
            el.addEventListener("pointermove", (e) => {
                if (e.pointerType !== "mouse") return;
                const r = el.getBoundingClientRect();
                el.style.setProperty("--sx", `${(e.clientX - r.left).toFixed(1)}px`);
                el.style.setProperty("--sy", `${(e.clientY - r.top).toFixed(1)}px`);
            });
        });

        document.querySelectorAll<HTMLElement>("[data-tilt]").forEach((el) => {
            const tiltSpring = makeSpring2D(
                0.11,
                0.78,
                (rx, ry) => {
                    el.style.setProperty("--rx", `${rx.toFixed(2)}deg`);
                    el.style.setProperty("--ry", `${ry.toFixed(2)}deg`);
                },
            );
            el.addEventListener("pointermove", (e) => {
                if (e.pointerType !== "mouse") return;
                const r = el.getBoundingClientRect();
                const x = (e.clientX - r.left) / r.width - 0.5;
                const y = (e.clientY - r.top) / r.height - 0.5;
                tiltSpring.setTarget(y * -4.6, x * 5.2);
                el.style.setProperty("--shx", `${((x + 0.5) * 100).toFixed(1)}%`);
                el.style.setProperty("--shy", `${((y + 0.5) * 100).toFixed(1)}%`);
            });
            el.addEventListener("pointerleave", () => {
                tiltSpring.setTarget(0, 0);
            });
        });
    }

    // 8. Homepage Reelwall & Gallery Lightbox Handler (works across all lightbox triggers)
    document.querySelectorAll<HTMLElement>("[data-lightbox-group]").forEach((group) => {
        const dialog = group.querySelector<HTMLDialogElement>("[data-gallery-dialog]");
        const triggers = Array.from(group.querySelectorAll<HTMLButtonElement>("[data-gallery-open]"));
        if (!dialog || triggers.length === 0) return;

        const img = dialog.querySelector<HTMLImageElement>("[data-gallery-image]")!;
        const desc = dialog.querySelector<HTMLElement>("[data-gallery-description]")!;
        const countEl = dialog.querySelector<HTMLElement>("[data-gallery-count]")!;
        let current = 0;
        let opener: HTMLButtonElement | undefined;
        let prevOverflow = "";

        const show = (index: number) => {
            current = (index + triggers.length) % triggers.length;
            const btn = triggers[current];
            img.src = btn.dataset.gallerySrc!;
            img.alt = btn.dataset.galleryCaption || btn.querySelector("img")?.alt || "";
            desc.textContent = btn.dataset.galleryCaption || "";
            countEl.textContent = `${current + 1} / ${triggers.length}`;
        };

        triggers.forEach((btn, i) => btn.addEventListener("click", () => {
            if (dialog.open) return;
            opener = btn;
            show(i);
            prevOverflow = document.body.style.overflow;
            document.body.style.overflow = "hidden";
            dialog.showModal();
        }));

        dialog.querySelector("[data-gallery-close]")?.addEventListener("click", () => dialog.close());
        dialog.querySelector("[data-gallery-previous]")?.addEventListener("click", () => show(current - 1));
        dialog.querySelector("[data-gallery-next]")?.addEventListener("click", () => show(current + 1));
        dialog.addEventListener("keydown", (e) => {
            if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                show(current + (e.key === "ArrowLeft" ? -1 : 1));
            }
        });
        dialog.addEventListener("click", (e) => {
            if (e.target === dialog) dialog.close();
        });
        dialog.addEventListener("close", () => {
            document.body.style.overflow = prevOverflow;
            opener?.focus({ preventScroll: true });
        });
    });
};

initThirdEyeMotion();
