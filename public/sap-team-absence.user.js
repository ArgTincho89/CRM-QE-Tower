// ==UserScript==
// @name         CRM QE · Acceso al calendario de equipo SAP
// @namespace    https://crm-qe-tower.local/
// @version      1.0.0
// @description  Abre el calendario de ausencias de reportes directos cuando se solicita desde CRM QE.
// @match        https://performancemanager.successfactors.eu/sf/timeoff*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  const MARKER = 'team-absence-direct-reports';
  const TEAM_CALENDAR_ID = 'idEssContainer---main--idShowTeamAbsenceCalendar';
  const DIRECT_REPORTS_ID = 'idTAC---main--idButtonDirectReports-button';
  const CONTROL_TIMEOUT_MS = 20000;
  const POLL_INTERVAL_MS = 250;

  if (window.location.origin !== 'https://performancemanager.successfactors.eu'
    || window.location.pathname !== '/sf/timeoff'
    || new URLSearchParams(window.location.search).get('crmView') !== MARKER
    || window.__crmQeTeamAbsenceShortcutRunning) return;

  window.__crmQeTeamAbsenceShortcutRunning = true;

  const getControl = (id) => window.sap?.ui?.getCore?.()?.byId?.(id) || null;

  const waitForControl = (id) => new Promise((resolve) => {
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      const control = getControl(id);
      if (control || Date.now() - startedAt >= CONTROL_TIMEOUT_MS) {
        window.clearInterval(timer);
        resolve(control);
      }
    }, POLL_INTERVAL_MS);
  });

  const pressControl = (control) => {
    if (typeof control?.firePress === 'function') {
      control.firePress();
      return true;
    }
    const element = control?.getDomRef?.();
    if (typeof element?.click === 'function') {
      element.click();
      return true;
    }
    return false;
  };

  void (async () => {
    try {
      const teamCalendar = await waitForControl(TEAM_CALENDAR_ID);
      if (!pressControl(teamCalendar)) return;

      // SAP renders the report filter after opening the team calendar; retain a bounded fallback.
      await new Promise((resolve) => window.setTimeout(resolve, 1000));
      const directReports = await waitForControl(DIRECT_REPORTS_ID);
      pressControl(directReports);
    } finally {
      window.__crmQeTeamAbsenceShortcutRunning = false;
    }
  })();
})();
