// Tropical Cyclone Heat Potential (TCHP) Interactive Animation Player
// Directly streams 5-day forecast frames from INCOIS-ROMS without local image storage.

(function () {
  'use strict';

  var currentParam = 'tchp'; // 'tchp' | 'sst' | 'ssha'
  var currentFrameIndex = 0;
  var isPlaying = false;
  var playTimer = null;
  var framesList = [];
  var imageCache = { tchp: {}, sst: {}, ssha: {} };
  var stepHours = [1, 4, 7, 10, 13, 16, 19, 22];

  function t(key, fallback) {
    if (globalThis.i18n && typeof globalThis.i18n.t === 'function') {
      return globalThis.i18n.t(key, fallback);
    }
    return fallback;
  }

  function getDateLocale() {
    const lang = globalThis.i18n && globalThis.i18n.currentLang;
    return lang && lang !== 'en' ? `${lang}-IN` : 'en-IN';
  }

  function formatRelativeDay(day) {
    const key = day === 0 ? 'tchp.today' : 'tchp.tomorrow';
    const fallback = day === 0 ? 'Today' : 'Tomorrow';
    const translated = t(key, '');
    if (translated) return translated;
    try {
      const rtf = new Intl.RelativeTimeFormat(getDateLocale(), { numeric: 'auto' });
      const formatted = rtf.format(day, 'day');
      return formatted ? formatted.charAt(0).toUpperCase() + formatted.slice(1) : fallback;
    } catch {
      return fallback;
    }
  }

  function formatDayName(day, curDay) {
    if (day === 0 || day === 1) return formatRelativeDay(day);
    const opts = { weekday: 'short', day: 'numeric', month: 'short' };
    try {
      return curDay.toLocaleDateString(getDateLocale(), opts);
    } catch {
      return curDay.toLocaleDateString('en-IN', opts);
    }
  }

  function getTargetFrames(param) {
    const list = [];
    const now = new Date();
    const istOffset = 5.5 * 60 * 60 * 1000;
    const istNow = new Date(now.getTime() + (now.getTimezoneOffset() * 60000) + istOffset);
    const start = new Date(istNow.getFullYear(), istNow.getMonth(), istNow.getDate());

    for (let day = 0; day < 6; day++) {
      const curDay = new Date(start.getTime() + day * 86400000);
      const dd = String(curDay.getDate()).padStart(2, '0');
      const mm = String(curDay.getMonth() + 1).padStart(2, '0');
      const yyyy = curDay.getFullYear();
      const dateStr = `${dd}-${mm}-${yyyy}`;

      for (let i = 0; i < stepHours.length; i++) {
        const h = stepHours[i];
        const hhmm = String(h).padStart(2, '0') + '00';
        const url = `https://incois.gov.in/datasets/forecast_nowcast/TCHP/roms/${param}/${dateStr}--${hhmm}.gif`;

        const dayName = formatDayName(day, curDay);
        const timeLabel = `${dayName} ${String(h).padStart(2, '0')}:00 IST`;

        list.push({
          url: url,
          label: timeLabel,
          dateStr: dateStr,
          hour: h
        });
      }
    }
    return list;
  }

  function preloadLookahead(param, startIndex, count = 2) {
    if (!framesList.length) return;
    if (!imageCache[param]) {
      imageCache[param] = {};
    }
    const maxLookahead = Math.min(count, framesList.length - 1);
    for (let offset = 1; offset <= maxLookahead; offset++) {
      const targetIdx = (startIndex + offset) % framesList.length;
      const frame = framesList[targetIdx];
      if (frame && !imageCache[param][frame.url]) {
        const img = new Image();
        img.src = frame.url;
        imageCache[param][frame.url] = img;
      }
    }
  }

  function setOverlayState(overlay, visible, message, i18nKey = 'tchp.loading') {
    if (!overlay) return;
    const span = overlay.querySelector('span') || overlay;
    if (span !== overlay && typeof span.setAttribute === 'function') {
      span.setAttribute('data-i18n', i18nKey);
    }
    span.textContent = message || t('tchp.loading', 'Loading forecast map…');
    overlay.style.display = visible ? 'flex' : 'none';
  }

  function updateFrameDisplay(index) {
    if (!framesList.length) return;
    if (index < 0) index = 0;
    if (index >= framesList.length) index = framesList.length - 1;
    currentFrameIndex = index;

    const param = currentParam;
    const frame = framesList[currentFrameIndex];
    const img = document.getElementById('tchpImageDisplay');
    const overlay = document.getElementById('tchpLoadingOverlay');
    const label = document.getElementById('tchpTimeLabel');
    const slider = document.getElementById('tchpTimeSlider');

    if (slider) {
      slider.value = currentFrameIndex;
      slider.max = framesList.length - 1;
    }

    if (label) {
      label.textContent = frame.label;
    }

    if (img) {
      const cached = imageCache[param] && imageCache[param][frame.url];
      const isReady = cached && cached.complete && cached.naturalWidth > 0;

      if (isReady) {
        setOverlayState(overlay, false);
        img.src = frame.url;
        preloadLookahead(param, index, 2);
      } else {
        // Show loading overlay if no image is displayed yet or when switching frames while an error was shown
        if (!img.getAttribute('src') || (overlay && overlay.style.display === 'flex')) {
          setOverlayState(overlay, true, t('tchp.loading', 'Loading forecast map…'));
        }
        const tempImg = new Image();
        tempImg.onload = function () {
          if (currentParam === param && currentFrameIndex === index) {
            img.src = frame.url;
            setOverlayState(overlay, false);
            preloadLookahead(param, index, 2);
          }
        };
        tempImg.onerror = function () {
          if (currentParam === param && currentFrameIndex === index) {
            setOverlayState(overlay, true, t('tchp.load_error', 'Forecast frame unavailable. Check INCOIS TCHP portal.'), 'tchp.load_error');
          }
        };
        tempImg.src = frame.url;
        if (imageCache[param]) {
          imageCache[param][frame.url] = tempImg;
        }
      }
    }
  }

  function startPlayback() {
    if (isPlaying) return;
    isPlaying = true;
    const btn = document.getElementById('tchpPlayPauseBtn');
    if (btn) {
      btn.setAttribute('data-i18n', 'tchp.pause');
      btn.textContent = t('tchp.pause', '⏸ Pause');
    }

    playTimer = setInterval(function () {
      let nextIndex = currentFrameIndex + 1;
      if (nextIndex >= framesList.length) {
        nextIndex = 0;
      }
      updateFrameDisplay(nextIndex);
    }, 1000);
  }

  function pausePlayback() {
    if (!isPlaying) return;
    isPlaying = false;
    if (playTimer) {
      clearInterval(playTimer);
      playTimer = null;
    }
    const btn = document.getElementById('tchpPlayPauseBtn');
    if (btn) {
      btn.setAttribute('data-i18n', 'tchp.play');
      btn.textContent = t('tchp.play', '▶ Play');
    }
  }

  function togglePlayback() {
    if (isPlaying) {
      pausePlayback();
    } else {
      startPlayback();
    }
  }

  function initTchpViewer() {
    framesList = getTargetFrames(currentParam);

    currentFrameIndex = 0;
    updateFrameDisplay(0);

    const playPauseBtn = document.getElementById('tchpPlayPauseBtn');
    const prevBtn = document.getElementById('tchpPrevBtn');
    const nextBtn = document.getElementById('tchpNextBtn');
    const slider = document.getElementById('tchpTimeSlider');
    const tabs = document.querySelectorAll('.tchp-tab-btn');

    if (playPauseBtn && !playPauseBtn.dataset.wired) {
      playPauseBtn.dataset.wired = 'true';
      playPauseBtn.addEventListener('click', togglePlayback);
    }

    if (prevBtn && !prevBtn.dataset.wired) {
      prevBtn.dataset.wired = 'true';
      prevBtn.addEventListener('click', function () {
        pausePlayback();
        updateFrameDisplay(currentFrameIndex - 1);
      });
    }

    if (nextBtn && !nextBtn.dataset.wired) {
      nextBtn.dataset.wired = 'true';
      nextBtn.addEventListener('click', function () {
        pausePlayback();
        updateFrameDisplay(currentFrameIndex + 1);
      });
    }

    if (slider && !slider.dataset.wired) {
      slider.dataset.wired = 'true';
      slider.addEventListener('input', function () {
        pausePlayback();
        updateFrameDisplay(parseInt(this.value, 10));
      });
    }

    tabs.forEach(function (tab) {
      if (!tab.dataset.wired) {
        tab.dataset.wired = 'true';
        tab.addEventListener('click', function () {
          tabs.forEach(t => t.classList.remove('active'));
          this.classList.add('active');
          currentParam = this.dataset.param || 'tchp';
          framesList = getTargetFrames(currentParam);
          updateFrameDisplay(currentFrameIndex);
        });
      }
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    const openBtn = document.getElementById('openTchpDialog');
    const dialog = document.getElementById('tchpDialog');
    const closeBtn = document.getElementById('tchpDialogClose');

    if (openBtn && dialog) {
      openBtn.addEventListener('click', function () {
        initTchpViewer();
        dialog.showModal();
      });
    }

    if (closeBtn && dialog) {
      closeBtn.addEventListener('click', function () {
        pausePlayback();
        dialog.close();
      });
    }

    if (dialog) {
      dialog.addEventListener('click', function (e) {
        if (e.target === dialog) {
          pausePlayback();
          dialog.close();
        }
      });
      dialog.addEventListener('cancel', function () {
        pausePlayback();
      });
    }

    globalThis.addEventListener('oceanwatch:languagechange', function () {
      if (framesList.length) {
        framesList = getTargetFrames(currentParam);
        const label = document.getElementById('tchpTimeLabel');
        if (label && framesList[currentFrameIndex]) {
          label.textContent = framesList[currentFrameIndex].label;
        }
      }
      const btn = document.getElementById('tchpPlayPauseBtn');
      if (btn) {
        btn.setAttribute('data-i18n', isPlaying ? 'tchp.pause' : 'tchp.play');
        btn.textContent = isPlaying ? t('tchp.pause', '⏸ Pause') : t('tchp.play', '▶ Play');
      }
      const overlay = document.getElementById('tchpLoadingOverlay');
      const overlaySpan = overlay && overlay.querySelector('span');
      if (overlay && overlay.style.display === 'flex' && overlaySpan && overlaySpan.getAttribute('data-i18n') === 'tchp.load_error') {
        overlaySpan.textContent = t('tchp.load_error', 'Forecast frame unavailable. Check INCOIS TCHP portal.');
      }
    });
  });

  globalThis.openTchpModal = function () {
    const dialog = document.getElementById('tchpDialog');
    if (dialog) {
      initTchpViewer();
      dialog.showModal();
    }
  };
})();
