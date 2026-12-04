const crewSection = document.querySelector(".team");

if (crewSection) {
  const track = crewSection.querySelector("#team-crew");
  const cards = track ? [...track.querySelectorAll(".member")] : [];
  const controls = crewSection.querySelector(".crew-controls");
  const counter = crewSection.querySelector(".crew-counter");
  const prevBtn = crewSection.querySelector("[data-crew-prev]");
  const nextBtn = crewSection.querySelector("[data-crew-next]");
  const progressWrap = crewSection.querySelector(".crew-progress");
  const progressBar = crewSection.querySelector(".crew-progress-bar");

  if (track && cards.length > 0 && controls && prevBtn && nextBtn) {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const AUTO_MS = 4500;
    const isRtl = () => getComputedStyle(track).direction === "rtl";
    const pad = (n) => String(n).padStart(2, "0");

    let activeIndex = 0;
    let maxIndex = 0;
    let isHovered = false;
    let isFocused = false;
    let isTouching = false;
    let isInView = true;
    let autoTimer = null;
    let scrollTick = null;

    const getCardOffset = (card) => {
      const firstRect = cards[0].getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      return isRtl() ? firstRect.right - cardRect.right : cardRect.left - firstRect.left;
    };

    const getScrollPosition = () => {
      const trackRect = track.getBoundingClientRect();
      const firstRect = cards[0].getBoundingClientRect();
      return isRtl() ? firstRect.right - trackRect.right : trackRect.left - firstRect.left;
    };

    const computeMaxIndex = () => {
      const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
      if (maxScroll <= 2) return 0;
      for (let i = 0; i < cards.length; i++) {
        if (getCardOffset(cards[i]) >= maxScroll - 4) return i;
      }
      return cards.length - 1;
    };

    const detectActiveIndex = () => {
      if (maxIndex === 0) return 0;
      const pos = getScrollPosition();
      let closest = 0;
      let minDist = Infinity;
      for (let i = 0; i <= maxIndex; i++) {
        const target = Math.min(getCardOffset(cards[i]), Math.max(0, track.scrollWidth - track.clientWidth));
        const dist = Math.abs(target - pos);
        if (dist < minDist) {
          minDist = dist;
          closest = i;
        }
      }
      return closest;
    };

    const renderState = () => {
      const totalStops = maxIndex + 1;
      const overflowing = maxIndex > 0;
      controls.hidden = !overflowing;
      if (progressWrap) progressWrap.hidden = !overflowing;

      if (counter && overflowing) {
        counter.textContent = `${pad(activeIndex + 1)} / ${pad(totalStops)}`;
      }
      if (progressBar && overflowing) {
        const ratio = (activeIndex + 1) / totalStops;
        progressBar.style.setProperty("--crew-progress", String(ratio));
      }

      cards.forEach((card, index) => {
        if (overflowing && index === activeIndex) {
          card.dataset.active = "true";
        } else {
          delete card.dataset.active;
        }
      });
    };

    const goTo = (index, instant = false) => {
      if (maxIndex === 0) return;
      const wrapped = ((index % (maxIndex + 1)) + (maxIndex + 1)) % (maxIndex + 1);
      activeIndex = wrapped;
      const maxScroll = Math.max(0, track.scrollWidth - track.clientWidth);
      const targetOffset = Math.min(getCardOffset(cards[wrapped]), maxScroll);
      const currentPos = getScrollPosition();
      const delta = targetOffset - currentPos;
      track.scrollBy({
        left: isRtl() ? -delta : delta,
        behavior: instant || reducedMotion.matches ? "auto" : "smooth",
      });
      renderState();
    };

    const stopAuto = () => {
      if (autoTimer) {
        clearInterval(autoTimer);
        autoTimer = null;
      }
    };

    const syncAuto = () => {
      stopAuto();
      const shouldRun =
        maxIndex > 0 &&
        !reducedMotion.matches &&
        !isHovered &&
        !isFocused &&
        !isTouching &&
        isInView &&
        !document.hidden;
      if (!shouldRun) return;
      autoTimer = setInterval(() => {
        goTo(activeIndex + 1);
      }, AUTO_MS);
    };

    const refresh = () => {
      maxIndex = computeMaxIndex();
      activeIndex = Math.min(detectActiveIndex(), maxIndex);
      renderState();
      syncAuto();
    };

    prevBtn.addEventListener("click", () => {
      goTo(activeIndex - 1);
      syncAuto();
    });

    nextBtn.addEventListener("click", () => {
      goTo(activeIndex + 1);
      syncAuto();
    });

    track.addEventListener("keydown", (event) => {
      if (maxIndex === 0) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const forward = isRtl() ? event.key === "ArrowLeft" : event.key === "ArrowRight";
      goTo(activeIndex + (forward ? 1 : -1));
      syncAuto();
    });

    track.addEventListener(
      "scroll",
      () => {
        if (scrollTick) return;
        scrollTick = requestAnimationFrame(() => {
          scrollTick = null;
          const next = detectActiveIndex();
          if (next !== activeIndex) {
            activeIndex = next;
            renderState();
          }
        });
      },
      { passive: true },
    );

    crewSection.addEventListener("pointerenter", () => {
      isHovered = true;
      syncAuto();
    });
    crewSection.addEventListener("pointerleave", () => {
      isHovered = false;
      syncAuto();
    });
    crewSection.addEventListener("focusin", () => {
      isFocused = true;
      syncAuto();
    });
    crewSection.addEventListener("focusout", (event) => {
      if (!crewSection.contains(event.relatedTarget)) {
        isFocused = false;
        syncAuto();
      }
    });
    track.addEventListener(
      "touchstart",
      () => {
        isTouching = true;
        syncAuto();
      },
      { passive: true },
    );
    track.addEventListener(
      "touchend",
      () => {
        isTouching = false;
        syncAuto();
      },
      { passive: true },
    );

    document.addEventListener("visibilitychange", syncAuto);
    reducedMotion.addEventListener("change", syncAuto);

    if ("IntersectionObserver" in window) {
      const observer = new IntersectionObserver(
        (entries) => {
          isInView = entries.some((entry) => entry.isIntersecting);
          syncAuto();
        },
        { threshold: 0.2 },
      );
      observer.observe(crewSection);
    }

    if ("ResizeObserver" in window) {
      const ro = new ResizeObserver(refresh);
      ro.observe(track);
    } else {
      window.addEventListener("resize", refresh);
    }

    refresh();
  }
}
