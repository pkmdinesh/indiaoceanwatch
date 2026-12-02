let deferredInstallPrompt = null;
    window.addEventListener('beforeinstallprompt',event => {
      event.preventDefault();
      deferredInstallPrompt = event;
      ids('installApp').hidden = false;
    });
    window.addEventListener('appinstalled',() => {
      deferredInstallPrompt = null;
      ids('installApp').hidden = true;
    });
    ids('installApp').addEventListener('click',async () => {
      if (!deferredInstallPrompt) { ids('installApp').hidden = true; return; }
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      ids('installApp').hidden = true;
    });
    ids('shareApp').setAttribute('aria-label','Show Ocean Watch QR code');
    ids('shareApp').querySelector('.share-label').textContent='QR';
    ids('shareApp').addEventListener('click',openShareDialog);
    ids('copyShareLink').addEventListener('click',copyShareUrl);
    ids('nativeShare').addEventListener('click',nativeShareUrl);
    ids('openOsfMap').addEventListener('click',()=>openOsfMap());
    ids('openPfzMap').addEventListener('click',openPfzMap);
    ids('shareOsfOverall').addEventListener('click',() => shareDialogText('Ocean Watch · Ocean State Forecast',osfOverallShareText(),null));
    ids('shareAdvisoryDialog').addEventListener('click',shareCurrentAdvisory);
    ids('shareSeismicDialog').addEventListener('click',shareCurrentSeismic);
    function formatMhwTitle(raw) {
      let title = String(raw || '').trim();
      title = title.replace(/^(?:the\s+)/i, '');
      title = title.replace(/\b[a-z]/g, c => c.toUpperCase());
      return title;
    }

    function parseMhwMessage(message) {
      if (!message) return [];
      const segments = String(message).split(';').map(s => s.trim()).filter(Boolean);
      return segments.map(seg => {
        const overMatch = seg.match(/over\s+(?:the\s+)?(.+?)\.?$/i);
        let title = overMatch ? formatMhwTitle(overMatch[1]) : 'Regional Observation';

        const catMatch = seg.match(/event\s+of\s+(.+?)\s+category(?:\s+with\s+area\s+of\s+spreading\s+([\d.]+%)?)?/i);
        const category = catMatch ? catMatch[1] : '';
        const spreading = catMatch && catMatch[2] ? catMatch[2] : '';

        let severity = 'watch';
        const catLower = category.toLowerCase();
        if (catLower.includes('extreme') || catLower.includes('severe') || catLower.includes('strong')) {
          severity = 'alert';
        } else if (catLower.includes('no heat wave') || catLower.includes('nil') || catLower.includes('none')) {
          severity = 'noThreat';
        } else if (catLower.includes('moderate')) {
          severity = 'watch';
        }

        return {
          title,
          category: category || 'Observed',
          spreading,
          text: seg.endsWith('.') ? seg : `${seg}.`,
          severity
        };
      });
    }

    async function renderMarineHeatWaveDialog() {
      const container = ids('marineHeatWaveCards');
      if (!container) return;

      let data = globalThis.latestStatusData || latestStatusData;
      if (!data?.marineHeatWave?.message) {
        try {
          const res = await fetch('./status.json', { cache: 'no-store' });
          if (res.ok) {
            data = await res.json();
            globalThis.latestStatusData = data;
            latestStatusData = data;
          }
        } catch { }
      }

      const rawMessage = data?.marineHeatWave?.message || '';
      if (!rawMessage) {
        const unavailMsg = globalThis.i18n?.t('mhw.unavailable', 'Marine Heat Wave message is unavailable. Open the official page for the latest information.') || 'Marine Heat Wave message is unavailable. Open the official page for the latest information.';
        container.innerHTML = `<article class="district-advisory"><p>${escapeHtml(unavailMsg)}</p></article>`;
        return;
      }

      const items = parseMhwMessage(rawMessage);
      if (items.length === 0) {
        const translatedRaw = globalThis.i18n?.translateMhwText(rawMessage) || rawMessage;
        container.innerHTML = `<article class="district-advisory"><p>${escapeHtml(translatedRaw)}</p></article>`;
        return;
      }

      container.innerHTML = items.map(item => {
        const translatedText = globalThis.i18n?.translateMhwText(item.text) || item.text;
        const translatedTitle = globalThis.i18n?.translateCoralArea(item.title) || globalThis.i18n?.translateSectorName(item.title) || item.title;
        const safeSeverity = escapeHtml(item.severity);
        return `
        <article class="district-advisory severity-${safeSeverity}">
          <div class="district-advisory-head">
            <h3>${escapeHtml(translatedTitle)}</h3>
            <span class="severity-pill ${safeSeverity}">${escapeHtml(item.category)}${item.spreading ? ` · ${escapeHtml(item.spreading)}` : ''}</span>
          </div>
          <p>${escapeHtml(translatedText)}</p>
        </article>
      `;
      }).join('');
    }

    async function renderCoralBleachingDialog() {
      const container = ids('coralBleachingCards');
      if (!container) return;

      let data = globalThis.latestStatusData || latestStatusData;
      if (!data?.coralBleaching?.regions || data.coralBleaching.regions.length === 0) {
        try {
          const res = await fetch('./status.json', { cache: 'no-store' });
          if (res.ok) {
            data = await res.json();
            globalThis.latestStatusData = data;
            latestStatusData = data;
          }
        } catch { }
      }

      const regions = data?.coralBleaching?.regions || [];
      if (!regions.length) {
        const unavailMsg = globalThis.i18n?.t('cbas.unavailable', 'Coral Bleaching Alert data is currently unavailable. Please verify with the official INCOIS CBAS portal.') || 'Coral Bleaching Alert data is currently unavailable. Please verify with the official INCOIS CBAS portal.';
        container.innerHTML = `<article class="district-advisory"><p>${escapeHtml(unavailMsg)}</p></article>`;
        return;
      }

      const hsLbl = globalThis.i18n?.t('cbas.hotspot_lbl', 'HotSpot (Instant):') || 'HotSpot (Instant):';
      const dhwLbl = globalThis.i18n?.t('cbas.dhw_lbl', 'DHW (12-Wk Cumulative):') || 'DHW (12-Wk Cumulative):';

      container.innerHTML = regions.map(reg => {
        const sev = reg.severity || 'safe';
        const safeSev = escapeHtml(sev);
        const isAlert = sev === 'warning' || sev === 'alert';
        const isWatch = sev === 'watch';
        const icon = isAlert ? '🔴' : (isWatch ? '🟡' : '🟢');
        const translatedArea = globalThis.i18n?.translateCoralArea(reg.area) || reg.area;
        const translatedDhw = globalThis.i18n?.translateStressLevel(reg.dhw) || reg.dhw || 'No Stress';
        const translatedHs = globalThis.i18n?.translateStressLevel(reg.hs) || reg.hs || 'No Stress';
        return `
          <article class="district-advisory coral-region-card severity-${safeSev}">
            <div class="district-advisory-head">
              <h3>${icon} ${escapeHtml(translatedArea)}</h3>
              <span class="severity-pill ${safeSev}">${escapeHtml(translatedDhw)}</span>
            </div>
            <div class="coral-card-metrics">
              <div class="coral-metric-row">
                <span class="coral-metric-label">${escapeHtml(hsLbl)}</span>
                <strong class="coral-metric-value">${escapeHtml(translatedHs)}</strong>
              </div>
              <div class="coral-metric-row">
                <span class="coral-metric-label">${escapeHtml(dhwLbl)}</span>
                <strong class="coral-metric-value">${escapeHtml(translatedDhw)}</strong>
              </div>
            </div>
          </article>
        `;
      }).join('');
    }

    if (ids('openMarineHeatWave')) {
      ids('openMarineHeatWave').addEventListener('click', async () => {
        await renderMarineHeatWaveDialog();
        ids('marineHeatWaveDialog').showModal();
      });
    }

    if (ids('openCoralBleaching')) {
      ids('openCoralBleaching').addEventListener('click', async () => {
        await renderCoralBleachingDialog();
        ids('coralBleachingDialog').showModal();
      });
    }

    if (ids('openAbisDialog')) {
      ids('openAbisDialog').addEventListener('click', () => {
        ids('abisDialog').showModal();
      });
    }

    let lastResumeRefreshTime = Date.now();
    function throttledResumeRefresh(force = false) {
      const now = Date.now();
      if (force || now - lastResumeRefreshTime >= 30000) {
        lastResumeRefreshTime = now;
        if (typeof loadStatus === 'function') loadStatus().catch(() => {});
        checkAppUpdates();
      }
    }

    loadStatus().catch(() => {});
    window.addEventListener('pageshow', () => throttledResumeRefresh());
    function wireDialog(dialogId, closeButtonId, closeOnBackdrop = true) {
      const dialog = ids(dialogId);
      const closeButton = ids(closeButtonId);
      if (!dialog || !closeButton) return;

      closeButton.addEventListener('click', () => dialog.close());
      dialog.addEventListener('click', event => {
        if (closeOnBackdrop && event.target === dialog) dialog.close();
      });
      dialog.addEventListener('cancel', event => {
        event.preventDefault();
        dialog.close();
      });
    }
    wireDialog('advisoryDialog','advisoryDialogClose');
    wireDialog('osfMapDialog','osfMapClose',false);
    wireDialog('pfzMapDialog','pfzMapClose',false);
    wireDialog('seismicDialog','seismicDialogClose');
    wireDialog('shareDialog','shareDialogClose');
    wireDialog('marineHeatWaveDialog','marineHeatWaveClose');
    wireDialog('coralBleachingDialog','coralBleachingClose');
    wireDialog('abisDialog','abisClose');
    wireDialog('notificationDialog','notificationDialogClose');
    wireDialog('voiceSummaryDialog','voiceSummaryClose');
    wireDialog('pfzCompassModal','pfzCompassClose');
    const compassDialog = ids('pfzCompassModal');
    if (compassDialog) {
      compassDialog.addEventListener('close', () => {
        if (typeof stopDeviceCompassSensors === 'function') stopDeviceCompassSensors();
      });
    }
    const scheduleIdle = window.requestIdleCallback || (cb => setTimeout(cb, 60));
    scheduleIdle(() => {
      if (!document.querySelector('link[rel="manifest"]')) {
        const manifestLink = document.createElement('link');
        manifestLink.rel = 'manifest';
        manifestLink.href = 'manifest.webmanifest';
        document.head.appendChild(manifestLink);
      }
      if (typeof initPortTides === 'function') initPortTides();
      if (typeof initPfzControls === 'function') initPfzControls();
      if (typeof initNotifications === 'function') initNotifications();
      if (typeof initVoiceSummary === 'function') initVoiceSummary();
      if ('serviceWorker' in navigator) {
        const hadController = Boolean(navigator.serviceWorker.controller);

        function showUpdateBanner() {
          if (ids('swUpdateBanner')) return;
          const banner = document.createElement('aside');
          banner.id = 'swUpdateBanner';
          banner.className = 'sw-update-banner';
          banner.setAttribute('role', 'alert');
          banner.setAttribute('aria-live', 'assertive');
          const updateMsg = globalThis.i18n?.t('sw.update_available', 'Advisory update available') || 'Advisory update available';
          const refreshLbl = globalThis.i18n?.t('sw.refresh', 'Refresh') || 'Refresh';
          banner.innerHTML = `
            <div class="sw-update-content">
              <span class="sw-update-icon" aria-hidden="true">⚠️</span>
              <span class="sw-update-text" data-i18n="sw.update_available">${escapeHtml(updateMsg)}</span>
            </div>
            <button type="button" class="sw-update-btn" id="swRefreshBtn" data-i18n="sw.refresh">${escapeHtml(refreshLbl)}</button>
          `;
          document.body.appendChild(banner);

          banner.querySelector('#swRefreshBtn')?.addEventListener('click', () => {
            window.location.reload();
          });
        }

        navigator.serviceWorker.addEventListener('controllerchange', () => {
          if (hadController) {
            showUpdateBanner();
          }
        });

        navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
          .then(registration => {
            if (registration.waiting && hadController) {
              showUpdateBanner();
            }
            registration.addEventListener('updatefound', () => {
              const newWorker = registration.installing;
              if (newWorker) {
                newWorker.addEventListener('statechange', () => {
                  if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                    showUpdateBanner();
                  }
                });
              }
            });
            registration.update().catch(() => {});
          })
          .catch(() => {});
      }
    });

    function checkAppUpdates() {
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.getRegistration().then(reg => {
          if (reg) reg.update().catch(() => {});
        }).catch(() => {});
      }
    }

    let printOpenedDetails = [];
    window.addEventListener('beforeprint',() => {
      printOpenedDetails = [...document.querySelectorAll('details:not([open])')];
      printOpenedDetails.forEach(detail => { detail.open = true; });
      if (ids('seismicDialog')?.open && seismicMap) {
        seismicMap.invalidateSize({animate:false});
      }
    });
    window.addEventListener('afterprint',() => {
      printOpenedDetails.forEach(detail => { detail.open = false; });
      printOpenedDetails = [];
    });
    window.addEventListener('focus', () => throttledResumeRefresh());
    window.addEventListener('online', () => throttledResumeRefresh(true));
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        throttledResumeRefresh();
      }
    });

