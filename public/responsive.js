/* Geometry helpers only: never reload or rebuild application state on resize. */
(function () {
  'use strict';
  const root = document.documentElement;

  function chartSize(container) {
    const style = getComputedStyle(container);
    const legend = container.querySelector('.u-legend');
    return {
      width: Math.max(1, Math.floor(container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight))),
      height: Math.max(100, Math.floor(container.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
        - (legend ? legend.getBoundingClientRect().height + 8 : 32))),
    };
  }

  function observeChart(container, getChart) {
    let frame;
    function resize() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const chart = getChart();
        if (!chart || !container.clientWidth || !container.clientHeight) return;
        const size = chartSize(container);
        // setSize preserves the instance, selected series and current zoom.
        if (chart.width !== size.width || chart.height !== size.height) {
          chart.setSize(size);
          resize(); // measure again after the legend wraps to the new width
        }
      });
    }
    if (window.ResizeObserver) {
      const observer = new ResizeObserver(resize);
      observer.observe(container);
    }
    window.addEventListener('resize', resize, { passive: true });
    // Newly rendered chart legends can wrap without changing the container.
    new MutationObserver(resize).observe(container, { childList: true });
    return resize;
  }
  window.HomelabLayout = { chartSize, observeChart };

  function mount() {
    const viewport = window.visualViewport;
    let frame;
    function updateViewport() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // Leave pinch zoom to the browser; shrinking the app would fight it.
        if (viewport && Math.abs(viewport.scale - 1) > 0.01) return;
        root.style.setProperty('--visual-height', `${viewport ? viewport.height : window.innerHeight}px`);
        root.style.setProperty('--visual-top', `${viewport ? viewport.offsetTop : 0}px`);
      });
    }
    window.addEventListener('resize', updateViewport, { passive: true });
    window.addEventListener('pageshow', updateViewport);
    if (viewport) {
      viewport.addEventListener('resize', updateViewport, { passive: true });
      viewport.addEventListener('scroll', updateViewport, { passive: true });
    }
    updateViewport();

    const chrome = document.querySelector('.page-chrome');
    if (chrome && window.ResizeObserver) {
      new ResizeObserver(() => root.style.setProperty('--chrome-height', `${chrome.offsetHeight}px`)).observe(chrome);
    }
    const input = document.querySelector('.conversation-page textarea');
    const transcript = document.querySelector('.conversation-page .transcript');
    if (!input || !transcript) return;

    let atBottom = true;
    transcript.addEventListener('scroll', () => {
      atBottom = transcript.scrollHeight - transcript.clientHeight - transcript.scrollTop < 24;
    }, { passive: true });
    if (window.ResizeObserver) {
      let inputWidth = 0;
      new ResizeObserver(() => {
        if (input.clientWidth !== inputWidth) {
          inputWidth = input.clientWidth;
          input.dispatchEvent(new Event('input')); // remeasure wrapped draft, preserving selection
        }
        if (atBottom) transcript.scrollTop = transcript.scrollHeight;
      }).observe(transcript);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
