const nmsOperations = (() => {
  const byId = id => document.getElementById(id);
  const dialog = byId('ops-dialog');
  const panel = byId('ops-body');
  const alarmMenu = byId('alarm-menu');
  let currentAlarmId = null;
  let notificationRegistration;
  let isAdmin = false;

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  async function api(path, values) {
    const response = await fetch(path, values === undefined ? undefined : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
    });
    const text = await response.text();
    let result = null;
    if (text) {
      try { result = JSON.parse(text); } catch { result = null; }
    }
    if (!response.ok) {
      throw new Error(result?.message || ('Server mengembalikan HTTP ' + response.status + '. Coba lagi.'));
    }
    if (result === null) {
      throw new Error('Respons server bukan JSON yang valid (HTTP ' + response.status + ').');
    }
    return result;
  }

  const time = value => new Date(value).toLocaleString('id-ID', { timeZone: 'Asia/Makassar' }) + ' WITA';

  function open(title) {
    byId('ops-title').textContent = title;
    panel.replaceChildren(element('p', 'Memuat data…'));
    if (!dialog.open) dialog.showModal();
    return panel;
  }

  function items(records, describe, empty) {
    if (!records.length) return element('p', empty);
    const list = element('ul', null, 'ops-items');
    for (const record of records) list.append(element('li', describe(record)));
    return list;
  }

  async function enableNotifications(button, status) {
    if (!('Notification' in window) || !('serviceWorker' in navigator)) {
      status.textContent = 'Browser ini tidak mendukung notifikasi NMS.';
      return;
    }
    try {
      if (await Notification.requestPermission() !== 'granted') {
        status.textContent = 'Izin notifikasi belum diberikan.';
        return;
      }
      notificationRegistration = await navigator.serviceWorker.register('/nms-worker.js');
      button.disabled = true;
      status.textContent = 'Notifikasi aktif saat dashboard ini terbuka.';
    } catch {
      status.textContent = 'Notifikasi tidak dapat diaktifkan di browser ini.';
    }
  }

  function formatDuration(ms) {
    const secs = Math.max(0, Math.floor((ms || 0) / 1000));
    if (secs < 60) return secs + 'd';
    const mins = Math.floor(secs / 60);
    if (mins < 60) return mins + 'm ' + (secs % 60) + 'd';
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return hrs + 'j ' + (mins % 60) + 'm';
    const days = Math.floor(hrs / 24);
    return days + 'h ' + (hrs % 24) + 'j';
  }

  function witaDateKey(ts) {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Makassar', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(ts));
  }

  function witaDateLabel(ts) {
    return new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Makassar', weekday: 'long', day: 'numeric', month: 'short', year: 'numeric',
    }).format(new Date(ts));
  }

  function witaClock(ts) {
    return new Intl.DateTimeFormat('id-ID', {
      timeZone: 'Asia/Makassar', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).format(new Date(ts)) + ' WITA';
  }

  async function refreshAlarms() {
    try {
      const payload = await api('/api/alarms?grouped=1');
      const todayList = Array.isArray(payload?.today) ? payload.today : [];
      const historyList = Array.isArray(payload?.history) ? payload.history : [];
      const activeToday = todayList.filter(alarm => alarm.until === null);
      alarmMenu.textContent = activeToday.length ? 'Alarm (' + activeToday.length + ')' : 'Alarm';
      const maximum = Math.max(0, ...todayList.map(a => a.id), ...historyList.map(a => a.id));
      if (currentAlarmId !== null) {
        for (const alarm of activeToday.filter(item => item.id > currentAlarmId)) {
          if (window.AndroidNotifier && typeof window.AndroidNotifier.postNotification === 'function') {
            try { window.AndroidNotifier.postNotification(alarm.title, alarm.detail); } catch {}
          }
          if (notificationRegistration) {
            await notificationRegistration.showNotification(alarm.title, {
              body: alarm.detail, tag: 'momo-alarm-' + alarm.id, icon: '/momo-logo.png',
            }).catch(() => {});
          }
        }
      }
      currentAlarmId = Math.max(currentAlarmId ?? 0, maximum);
      return payload;
    } catch {
      return null;
    }
  }

  function renderAlarmCard(alarm, isHistoryTab) {
    const isActive = alarm.until === null;
    const cardClass = 'alarm-card ' + (!isActive ? 'is-resolved' : isHistoryTab ? 'is-stale-down' : 'is-active');
    const card = element('article', null, cardClass);

    const top = element('div', null, 'alarm-card-top');
    const titleWrap = element('div', null, 'alarm-card-title');
    const statusText = !isActive ? 'Pulih' : isHistoryTab ? 'Masih Down' : 'Aktif';
    const statusCls = !isActive ? 'b-resolved' : isHistoryTab ? 'b-stale' : 'b-active';
    titleWrap.append(element('span', statusText, 'alarm-badge ' + statusCls));

    const kindMap = { olt: ['OLT', 'b-olt'], mass: ['Massal', 'b-mass'], onu: ['ONU', 'b-onu'] };
    const [kindLabel, kindCls] = kindMap[alarm.kind] || ['ONU', 'b-onu'];
    titleWrap.append(element('span', kindLabel, 'alarm-badge ' + kindCls));
    titleWrap.append(element('strong', alarm.title || 'Alarm'));

    const durMs = (alarm.until ?? Date.now()) - alarm.at;
    const timeLabel = witaClock(alarm.at);
    const rightTime = element('span', timeLabel, 'alarm-card-time');
    top.append(titleWrap, rightTime);

    const detail = element('p', alarm.detail || '—', 'alarm-card-detail');
    const durText = alarm.until
      ? 'Durasi ' + formatDuration(durMs)
      : (isHistoryTab ? 'Belum pulih (' + formatDuration(durMs) + ')' : 'Berlangsung ' + formatDuration(durMs));
    const metaParts = ['Mulai ' + witaClock(alarm.at)];
    if (alarm.until) metaParts.push('Pulih ' + witaClock(alarm.until));
    metaParts.push(durText);
    const meta = element('p', metaParts.join(' · '), 'alarm-card-meta');

    card.append(top, detail, meta);
    return card;
  }

  alarmMenu.addEventListener('click', async () => {
    const target = open('Alarm & Log Jaringan');
    const payload = await refreshAlarms();
    if (!dialog.open || byId('ops-title').textContent !== 'Alarm & Log Jaringan') return;
    if (!payload) {
      target.replaceChildren(element('p', 'Alarm tidak bisa dimuat.'));
      return;
    }

    let activeTab = 'today';
    const todayList = Array.isArray(payload.today) ? payload.today : [];
    const historyList = Array.isArray(payload.history) ? payload.history : [];
    const summary = payload.summary || {};

    const head = element('div', null, 'alarm-head');
    const tabs = element('div', null, 'alarm-tabs');
    const todayTabBtn = element('button', 'Alarm Hari Ini (' + (summary.todayTotal ?? todayList.length) + ')', 'range-pill');
    todayTabBtn.type = 'button';
    const logTabBtn = element('button', 'Log Alarm (' + (summary.historyTotal ?? historyList.length) + ')', 'range-pill');
    logTabBtn.type = 'button';
    tabs.append(todayTabBtn, logTabBtn);

    const notifWrap = element('div', null, 'alarm-notif-wrap');
    const button = element('button', 'Aktifkan notifikasi', 'restart-button');
    button.type = 'button';
    button.disabled = Boolean(notificationRegistration);
    const status = element('p', notificationRegistration ? 'Notifikasi aktif saat dashboard ini terbuka.' : '');
    status.setAttribute('role', 'status');
    button.addEventListener('click', () => void enableNotifications(button, status));
    notifWrap.append(button, status);
    head.append(tabs, notifWrap);

    const kpiRow = element('div', null, 'alarm-kpis');
    const filterRow = element('div', null, 'alarm-filters');
    const searchInput = element('input');
    Object.assign(searchInput, { type: 'search', placeholder: 'Cari OLT, pelanggan, atau detail…' });
    const kindSelect = element('select');
    for (const [val, label] of [['', 'Semua Jenis'], ['onu', 'Pelanggan Offline (ONU)'], ['mass', 'Gangguan Massal'], ['olt', 'OLT']]) {
      kindSelect.add(new Option(label, val));
    }
    const statusSelect = element('select');
    for (const [val, label] of [['', 'Semua Status'], ['active', 'Aktif / Belum Pulih'], ['resolved', 'Sudah Pulih']]) {
      statusSelect.add(new Option(label, val));
    }
    filterRow.append(searchInput, kindSelect, statusSelect);

    const listBox = element('div');

    function renderKpi(label, val, cls) {
      const box = element('div', null, 'alarm-kpi ' + (cls || ''));
      box.append(element('span', label), element('strong', String(val)));
      return box;
    }

    function renderView() {
      const isHist = activeTab === 'history';
      todayTabBtn.setAttribute('aria-pressed', String(!isHist));
      logTabBtn.setAttribute('aria-pressed', String(isHist));

      if (!isHist) {
        kpiRow.replaceChildren(
          renderKpi('Aktif Hari Ini', summary.todayActive ?? todayList.filter(a => a.until === null).length, 'is-red'),
          renderKpi('Pulih Hari Ini', summary.todayResolved ?? todayList.filter(a => a.until !== null).length, 'is-green'),
          renderKpi('Total Hari Ini', summary.todayTotal ?? todayList.length, 'is-blue'),
          renderKpi('OLT / Massal', summary.todayMassOlt ?? 0, 'is-amber')
        );
      } else {
        kpiRow.replaceChildren(
          renderKpi('Total Arsip (≤ 7 Hari)', summary.historyTotal ?? historyList.length, 'is-blue'),
          renderKpi('Masih Down Lama', summary.historyStillDown ?? historyList.filter(a => a.until === null).length, 'is-amber'),
          renderKpi('Sudah Pulih', (summary.historyTotal ?? historyList.length) - (summary.historyStillDown ?? 0), 'is-green'),
          renderKpi('OLT / Massal', summary.historyMassOlt ?? 0, 'is-red')
        );
      }

      const source = isHist ? historyList : todayList;
      const q = searchInput.value.trim().toLowerCase();
      const k = kindSelect.value;
      const st = statusSelect.value;
      const filtered = source.filter(a => {
        if (k && a.kind !== k) return false;
        if (st === 'active' && a.until !== null) return false;
        if (st === 'resolved' && a.until === null) return false;
        if (q && ![a.title, a.detail, a.kind, a.key].join(' ').toLowerCase().includes(q)) return false;
        return true;
      });

      if (!filtered.length) {
        const emptyText = source.length
          ? 'Tidak ada catatan yang cocok dengan filter.'
          : (isHist ? 'Belum ada arsip log alarm dari hari sebelumnya.' : 'Tidak ada alarm untuk hari ini.');
        listBox.replaceChildren(element('p', emptyText, 'genieacs-meta'));
        return;
      }

      if (!isHist) {
        const stack = element('div', null, 'alarm-list');
        for (const alarm of filtered) stack.append(renderAlarmCard(alarm, false));
        listBox.replaceChildren(stack);
        return;
      }

      const groups = new Map();
      for (const alarm of filtered) {
        const dk = witaDateKey(alarm.at);
        if (!groups.has(dk)) groups.set(dk, { label: witaDateLabel(alarm.at), items: [] });
        groups.get(dk).items.push(alarm);
      }
      const frag = document.createDocumentFragment();
      for (const group of groups.values()) {
        const stillDown = group.items.filter(a => a.until === null).length;
        const gHead = element('div', null, 'alarm-group-head');
        gHead.append(
          element('span', group.label),
          element('small', group.items.length + ' kejadian' + (stillDown ? ' · ' + stillDown + ' masih down' : ''))
        );
        const stack = element('div', null, 'alarm-list');
        for (const alarm of group.items) stack.append(renderAlarmCard(alarm, true));
        frag.append(gHead, stack);
      }
      listBox.replaceChildren(frag);
    }

    todayTabBtn.onclick = () => { activeTab = 'today'; renderView(); };
    logTabBtn.onclick = () => { activeTab = 'history'; renderView(); };
    searchInput.addEventListener('input', renderView);
    kindSelect.addEventListener('change', renderView);
    statusSelect.addEventListener('change', renderView);

    target.replaceChildren(head, kpiRow, filterRow, listBox);
    renderView();
  });

  const AUDIT_CLIENT_OPS = new Set(['reboot', 'delete', 'wifi', 'rename']);
  const AUDIT_AUTH_OPS = new Set(['login', 'pin_login', 'tech_add', 'tech_password', 'tech_delete', 'pin_change']);
  const AUDIT_OP_LABELS = {
    reboot: 'Restart Modem',
    delete: 'Hapus ONU',
    wifi: 'Ubah Wi-Fi',
    rename: 'Ubah Nama',
    login: 'Login Panel',
    pin_login: 'Login PIN',
    tech_add: 'Buat Teknisi',
    tech_password: 'Ganti Password',
    tech_delete: 'Hapus Teknisi',
    pin_change: 'Ubah PIN',
    olt_update: 'Kelola OLT',
    router_add: 'Tambah MikroTik',
    router_remove: 'Hapus MikroTik',
    config_import: 'Impor Konfigurasi',
    snmp_restart: 'Restart SNMP',
  };

  function auditCategory(op) {
    if (AUDIT_CLIENT_OPS.has(op)) return 'client';
    if (AUDIT_AUTH_OPS.has(op)) return 'auth';
    return 'system';
  }

  function renderAuditSection(container, records) {
    const list = Array.isArray(records) ? records : [];
    const todayKey = witaDateKey(Date.now());
    const clientCount = list.filter(e => auditCategory(e.operation) === 'client').length;
    const authCount = list.filter(e => auditCategory(e.operation) === 'auth').length;
    const sysCount = list.filter(e => auditCategory(e.operation) === 'system').length;
    const todayCount = list.filter(e => witaDateKey(e.at) === todayKey).length;
    const issueCount = list.filter(e => e.outcome === 'rejected' || e.outcome === 'uncertain').length;

    let activeCat = 'all';
    const tabsWrap = element('div', null, 'alarm-tabs');
    const tabDefs = [
      ['all', 'Semua (' + list.length + ')'],
      ['client', 'Tindakan Pelanggan (' + clientCount + ')'],
      ['auth', 'Login & Akun (' + authCount + ')'],
      ['system', 'Sistem & OLT (' + sysCount + ')'],
    ];
    const tabButtons = new Map();
    for (const [key, label] of tabDefs) {
      const btn = element('button', label, 'range-pill');
      btn.type = 'button';
      btn.onclick = () => { activeCat = key; renderAuditList(); };
      tabButtons.set(key, btn);
      tabsWrap.append(btn);
    }

    const kpiRow = element('div', null, 'alarm-kpis');
    const makeKpi = (label, val, cls) => {
      const box = element('div', null, 'alarm-kpi ' + cls);
      box.append(element('span', label), element('strong', String(val)));
      return box;
    };
    kpiRow.append(
      makeKpi('Total (7 Hari)', list.length, 'is-blue'),
      makeKpi('Aktivitas Hari Ini', todayCount, 'is-green'),
      makeKpi('Tindakan Pelanggan', clientCount, 'is-amber'),
      makeKpi('Ditolak / Belum Pasti', issueCount, 'is-red')
    );

    const filterRow = element('div', null, 'alarm-filters');
    const searchInput = element('input');
    Object.assign(searchInput, { type: 'search', placeholder: 'Cari klien, MAC, OLT, atau keterangan…' });
    const actorSelect = element('select');
    actorSelect.add(new Option('Semua Pengguna', ''));
    const actors = [...new Set(list.map(e => e.username).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    for (const actor of actors) actorSelect.add(new Option(actor, actor));

    const opSelect = element('select');
    opSelect.add(new Option('Semua Aksi', ''));
    const presentOps = [...new Set(list.map(e => e.operation).filter(Boolean))];
    for (const op of presentOps) opSelect.add(new Option(AUDIT_OP_LABELS[op] || op, op));
    filterRow.append(searchInput, actorSelect, opSelect);

    const bodyBox = element('div');
    const outcomeLabels = { sent: 'Berhasil', rejected: 'Ditolak', uncertain: 'Belum Pasti', request: 'Tercatat' };
    const recoveryLabels = { waiting: 'Pemulihan belum teramati', down: 'Teramati offline', online: 'Kembali online' };

    function renderAuditList() {
      for (const [k, btn] of tabButtons) btn.setAttribute('aria-pressed', String(k === activeCat));
      const q = searchInput.value.trim().toLowerCase();
      const actor = actorSelect.value;
      const opFilter = opSelect.value;

      const filtered = list.filter(e => {
        if (activeCat !== 'all' && auditCategory(e.operation) !== activeCat) return false;
        if (actor && e.username !== actor) return false;
        if (opFilter && e.operation !== opFilter) return false;
        if (q) {
          const hay = [
            AUDIT_OP_LABELS[e.operation] || e.operation,
            e.client_name,
            e.inventory_name,
            e.username,
            e.host,
            e.mac,
          ].filter(Boolean).join(' ').toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      if (!filtered.length) {
        bodyBox.replaceChildren(element('p', list.length ? 'Tidak ada aktivitas yang cocok dengan filter.' : 'Belum ada aktivitas tercatat.', 'genieacs-meta'));
        return;
      }

      const groups = new Map();
      for (const e of filtered) {
        const dk = witaDateKey(e.at);
        if (!groups.has(dk)) groups.set(dk, { label: witaDateLabel(e.at), items: [] });
        groups.get(dk).items.push(e);
      }

      const frag = document.createDocumentFragment();
      for (const grp of groups.values()) {
        const gHead = element('div', null, 'alarm-group-head');
        gHead.append(element('span', grp.label), element('small', grp.items.length + ' aktivitas'));
        const stack = element('div', null, 'alarm-list');

        for (const e of grp.items) {
          const cat = auditCategory(e.operation);
          const isClient = cat === 'client';
          const accent = e.outcome === 'rejected'
            ? 'is-active'
            : e.outcome === 'uncertain'
              ? 'is-stale-down'
              : isClient && e.outcome === 'sent'
                ? 'is-resolved'
                : '';
          const card = element('article', null, 'alarm-card ' + accent);
          const top = element('div', null, 'alarm-card-top');
          const titleWrap = element('div', null, 'alarm-card-title');

          const opCls = cat === 'client' ? 'b-onu' : cat === 'auth' ? 'b-purple' : 'b-olt';
          titleWrap.append(element('span', AUDIT_OP_LABELS[e.operation] || 'Aktivitas', 'alarm-badge ' + opCls));

          if (isClient || e.outcome !== 'sent') {
            const outText = e.operation === 'delete' && e.outcome === 'sent'
              ? 'Terhapus di OLT'
              : (outcomeLabels[e.outcome] || e.outcome || 'Tercatat');
            const outCls = e.outcome === 'rejected'
              ? 'b-active'
              : e.outcome === 'uncertain'
                ? 'b-stale'
                : 'b-resolved';
            titleWrap.append(element('span', outText, 'alarm-badge ' + outCls));
          }
          titleWrap.append(element('span', 'Oleh ' + (e.username || 'system'), 'alarm-badge b-user'));

          top.append(titleWrap, element('span', witaClock(e.at), 'alarm-card-time'));

          const subject = !isClient
            ? (e.client_name || AUDIT_OP_LABELS[e.operation] || 'Aktivitas sistem')
            : (e.client_name
                ? e.client_name
                : e.inventory_name
                  ? e.inventory_name + ' (nama saat ini)'
                  : 'Pelanggan belum teridentifikasi');
          const detail = element('p', subject, 'alarm-card-detail');
          card.append(top, detail);

          const metaParts = [];
          if (e.host) metaParts.push('Target: ' + e.host);
          if (e.mac) metaParts.push('MAC: ' + e.mac);
          if (e.operation === 'reboot' && ['sent', 'uncertain'].includes(e.outcome) && e.recovery) {
            metaParts.push(recoveryLabels[e.recovery] || e.recovery);
          }
          if (metaParts.length) {
            card.append(element('p', metaParts.join(' · '), 'alarm-card-meta'));
          }
          stack.append(card);
        }
        frag.append(gHead, stack);
      }
      bodyBox.replaceChildren(frag);
    }

    searchInput.addEventListener('input', renderAuditList);
    actorSelect.addEventListener('change', renderAuditList);
    opSelect.addEventListener('change', renderAuditList);

    container.replaceChildren(tabsWrap, kpiRow, filterRow, bodyBox);
    renderAuditList();
  }

  byId('admin-menu').addEventListener('click', async () => {
    const target = open('Admin');
    const form = element('form');
    for (const [name, label, type] of [['username', 'Username teknisi', 'text'], ['password', 'Password teknisi', 'password']]) {
      const field = element('label', label);
      const input = element('input');
      Object.assign(input, { name, type, required: true, maxLength: type === 'password' ? 128 : 32,
        minLength: type === 'password' ? 8 : 3, autocomplete: type === 'password' ? 'new-password' : 'off' });
      field.append(input);
      form.append(field);
    }
    const save = element('button', 'Buat akun teknisi', 'restart-button');
    const message = element('p');
    message.setAttribute('role', 'status');
    form.append(save, message);
    const accounts = element('div');
    const audit = element('div');
    const reload = async () => {
      const [users, records] = await Promise.all([api('/api/technicians'), api('/api/audit')]);
      const userList = element('ul', null, 'ops-items');
      for (const u of users) {
        const li = element('li');
        li.append(element('strong', u.username), element('span', ' · ' + (u.role === 'admin' ? 'Admin' : 'Teknisi')));
        if (u.role !== 'admin') {
          const btns = element('div', null, 'client-actions');
          const chgPw = element('button', 'Ganti Password', 'restart-button');
          chgPw.type = 'button';
          chgPw.onclick = async () => {
            const pw = window.prompt('Password baru untuk ' + u.username + ' (min. 8 karakter):');
            if (!pw) return;
            if (pw.length < 8 || pw.length > 128) {
              message.textContent = 'Password baru harus 8–128 karakter.';
              return;
            }
            chgPw.disabled = true;
            try {
              const res = await api('/api/technicians/password', { username: u.username, password: pw });
              message.textContent = res.message;
            } catch (err) {
              message.textContent = err.message;
            } finally {
              chgPw.disabled = false;
            }
          };
          const delBtn = element('button', 'Hapus', 'restart-button delete-onu');
          delBtn.type = 'button';
          delBtn.onclick = async () => {
            if (!window.confirm('Hapus akun teknisi ' + u.username + '?')) return;
            delBtn.disabled = true;
            try {
              const res = await api('/api/technicians/delete', { username: u.username });
              message.textContent = res.message;
              await reload();
            } catch (err) {
              message.textContent = err.message;
              delBtn.disabled = false;
            }
          };
          btns.append(chgPw, delBtn);
          li.append(btns);
        }
        userList.append(li);
      }
      accounts.replaceChildren(users.length ? userList : element('p', 'Belum ada akun.'));
      renderAuditSection(audit, records);
    };
    form.addEventListener('submit', async event => {
      event.preventDefault();
      save.disabled = true;
      try {
        const result = await api('/api/technicians', Object.fromEntries(new FormData(form)));
        form.reset();
        message.textContent = result.message;
        await reload();
      } catch (error) {
        message.textContent = error.message;
      } finally {
        save.disabled = false;
      }
    });
    const navGroup = element('div', null, 'client-actions');
    const manage = element('button', 'Manajemen OLT', 'restart-button');
    manage.type = 'button';
    manage.addEventListener('click', () => void showOltManagement());

    const manageRouter = element('button', 'Pengaturan MikroTik', 'restart-button');
    manageRouter.type = 'button';
    manageRouter.addEventListener('click', () => void showRouterManagement());

    const manageBackup = element('button', 'Cadangkan & Impor', 'restart-button');
    manageBackup.type = 'button';
    manageBackup.addEventListener('click', () => void showBackupManagement());

    const managePin = element('button', 'Atur PIN', 'restart-button');
    managePin.type = 'button';
    managePin.addEventListener('click', () => void showPinManagement());

    navGroup.append(manage, manageRouter, manageBackup, managePin);
    target.replaceChildren(navGroup, form, element('h3', 'Daftar akun'), accounts, element('h3', 'Log Aktivitas (Retensi 7 Hari)'), audit);
    try { await reload(); } catch (error) { message.textContent = error.message; }
  });

  async function showRouterManagement() {
    const target = open('Pengaturan Multi-MikroTik (Multi-Site)');
    const back = element('button', 'Kembali ke Admin', 'restart-button');
    back.type = 'button';
    back.addEventListener('click', () => byId('admin-menu').click());

    const form = element('form');
    const nameField = element('label', 'Nama Site / Router');
    const nameInput = element('input');
    nameInput.name = 'name';
    nameInput.placeholder = 'Contoh: MikroTik Site HSGQ';
    nameInput.maxLength = 60;
    nameInput.required = true;
    nameField.append(nameInput);

    const protoField = element('label', 'Mode Koneksi / Protokol');
    const protoSelect = element('select');
    protoSelect.name = 'protocol';
    protoSelect.add(new Option('REST HTTP (RouterOS v7)', 'http'));
    protoSelect.add(new Option('MikroTik API Port 8728 (ROS v6 & v7)', 'api'));
    protoField.append(protoSelect);

    const urlField = element('label', 'Alamat MikroTik (URL atau IP)');
    const urlInput = element('input');
    urlInput.name = 'url';
    urlInput.placeholder = 'http://10.0.1.2:808';
    urlInput.required = true;
    urlField.append(urlInput);

    const hint = element('p', 'Tip ROS 6 (RB750Gr3 dll.): aktifkan service "api" (port 8728) di WinBox → IP → Services.');
    hint.style.fontSize = '12px';
    hint.style.color = 'var(--muted)';

    protoSelect.addEventListener('change', () => {
      urlInput.placeholder = protoSelect.value === 'api' ? 'api://10.25.0.1:8728 (atau cukup 10.25.0.1)' : 'http://10.0.1.2:808';
    });

    const userField = element('label', 'Username REST');
    const userInput = element('input');
    userInput.name = 'username';
    userInput.placeholder = 'admin';
    userInput.required = true;
    userField.append(userInput);

    const passField = element('label', 'Password REST');
    const passInput = element('input');
    passInput.name = 'password';
    passInput.type = 'password';
    passInput.required = true;
    passField.append(passInput);

    const oltCheckWrap = element('div');
    oltCheckWrap.style.margin = '8px 0';
    const save = element('button', 'Tambah MikroTik', 'restart-button');
    const message = element('p');
    message.setAttribute('role', 'status');
    const statusBox = element('div');

    form.append(nameField, protoField, urlField, hint, userField, passField, oltCheckWrap, save);

    async function loadOltChoices() {
      try {
        const olts = await api('/api/admin/olts');
        const wrap = element('div');
        wrap.append(element('p', 'OLT Terkait di Site ini (kosongkan semua = cocokkan dengan semua OLT):'));
        for (const o of olts) {
          const lbl = element('label');
          lbl.style.display = 'flex';
          lbl.style.alignItems = 'center';
          lbl.style.gap = '8px';
          const cb = element('input');
          cb.type = 'checkbox';
          cb.name = 'oltHost';
          cb.value = o.host;
          cb.style.width = 'auto';
          cb.style.minHeight = 'auto';
          lbl.append(cb, element('span', o.name + ' (' + o.host + ')'));
          wrap.append(lbl);
        }
        oltCheckWrap.replaceChildren(wrap);
      } catch {}
    }

    async function loadRouters() {
      try {
        const list = await api('/api/admin/routers');
        if (!Array.isArray(list) || !list.length) {
          statusBox.replaceChildren(element('p', 'Belum ada MikroTik terdaftar.'));
          return;
        }
        const ul = element('ul', null, 'ops-items');
        for (const r of list) {
          const li = element('li');
          const stateText = r.error ? 'Error: ' + r.error
            : r.available ? 'Aktif · ' + r.activeSessions + ' sesi PPPoE'
            : 'Menunggu polling (' + (r.activeSessions ?? 0) + ' sesi)';
          const boundText = Array.isArray(r.oltHosts) && r.oltHosts.length
            ? 'OLT: ' + r.oltHosts.join(', ')
            : 'OLT: Semua';
          li.append(
            element('strong', r.name),
            element('p', r.url + ' · ' + stateText),
            element('p', boundText)
          );
          const del = element('button', 'Hapus MikroTik', 'restart-button delete-onu');
          del.type = 'button';
          del.onclick = async () => {
            if (!window.confirm('Hapus ' + r.name + ' (' + r.url + ')?')) return;
            del.disabled = true;
            try {
              const res = await api('/api/admin/routers', { action: 'remove', id: r.id });
              message.textContent = res.message;
              await loadRouters();
            } catch (err) {
              message.textContent = err.message;
              del.disabled = false;
            }
          };
          li.append(del);
          ul.append(li);
        }
        statusBox.replaceChildren(ul);
      } catch (err) {
        message.textContent = err.message;
      }
    }

    form.addEventListener('submit', async event => {
      event.preventDefault();
      save.disabled = true;
      message.textContent = 'Menyimpan MikroTik...';
      try {
        const fd = new FormData(form);
        const oltHosts = fd.getAll('oltHost');
        let rawUrl = String(fd.get('url') || '').trim();
        const proto = String(fd.get('protocol') || 'http');
        if (!/^[a-z]+:\/\//i.test(rawUrl)) {
          if (proto === 'api') {
            rawUrl = 'api://' + rawUrl + (rawUrl.includes(':') ? '' : ':8728');
          } else {
            rawUrl = 'http://' + rawUrl;
          }
        }
        const payload = {
          action: 'add',
          name: fd.get('name'),
          url: rawUrl,
          username: fd.get('username'),
          password: fd.get('password'),
          oltHosts,
        };
        const res = await api('/api/admin/routers', payload);
        message.textContent = res.message;
        form.reset();
        await loadRouters();
      } catch (err) {
        message.textContent = err.message;
      } finally {
        save.disabled = false;
      }
    });

    target.replaceChildren(back, form, message, element('h3', 'Daftar MikroTik Terdaftar'), statusBox);
    await Promise.all([loadOltChoices(), loadRouters()]);
  }

  async function showBackupManagement() {
    const target = open('Cadangkan & Impor Konfigurasi');
    const back = element('button', 'Kembali ke Admin', 'restart-button');
    back.type = 'button';
    back.addEventListener('click', () => byId('admin-menu').click());

    const exportBtn = element('button', 'Muat / Salin Konfigurasi JSON', 'restart-button');
    const exportArea = element('textarea');
    exportArea.style.width = '100%';
    exportArea.style.height = '120px';
    exportArea.style.fontFamily = 'monospace';
    exportArea.style.fontSize = '12px';
    exportArea.placeholder = 'Klik tombol di atas untuk memuat data konfigurasi';

    exportBtn.addEventListener('click', async () => {
      try {
        const data = await api('/api/admin/config/export');
        exportArea.value = JSON.stringify(data, null, 2);
        await navigator.clipboard?.writeText(exportArea.value);
        msg.textContent = 'Konfigurasi dimuat dan disalin ke clipboard!';
      } catch (err) {
        msg.textContent = err.message;
      }
    });

    const importForm = element('form');
    const importArea = element('textarea');
    importArea.style.width = '100%';
    importArea.style.height = '120px';
    importArea.style.fontFamily = 'monospace';
    importArea.style.fontSize = '12px';
    importArea.placeholder = 'Tempel JSON konfigurasi di sini untuk memulihkan...';
    importArea.required = true;

    const importBtn = element('button', 'Terapkan Impor JSON', 'restart-button');
    const msg = element('p');
    msg.setAttribute('role', 'status');

    importForm.append(importArea, importBtn);
    importForm.addEventListener('submit', async event => {
      event.preventDefault();
      if (!window.confirm('Terapkan konfigurasi ini? Data OLT & router akan diperbarui.')) return;
      importBtn.disabled = true;
      msg.textContent = 'Mengimpor...';
      try {
        const parsed = JSON.parse(importArea.value.trim());
        const res = await api('/api/admin/config/import', parsed);
        msg.textContent = res.message;
        importArea.value = '';
      } catch (err) {
        msg.textContent = 'Gagal impor: ' + err.message;
      } finally {
        importBtn.disabled = false;
      }
    });

    target.replaceChildren(back, element('h3', 'Ekspor Cadangan'), exportBtn, exportArea, element('h3', 'Impor Cadangan'), importForm, msg);
  }

  async function showPinManagement() {
    const target = open('Atur / Ganti PIN Keamanan');
    const back = element('button', 'Kembali ke Admin', 'restart-button');
    back.type = 'button';
    back.addEventListener('click', () => byId('admin-menu').click());

    const form = element('form');
    const label = element('label', 'PIN Baru (4–8 digit angka)');
    const input = element('input');
    input.type = 'password';
    input.inputMode = 'numeric';
    input.pattern = '[0-9]*';
    input.maxLength = 8;
    input.required = true;
    input.placeholder = 'Contoh: 123456';
    label.append(input);

    const save = element('button', 'Simpan PIN', 'restart-button');
    const msg = element('p');
    msg.setAttribute('role', 'status');

    form.append(label, save);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      save.disabled = true;
      try {
        const res = await api('/api/pin/setup', { pin: input.value.trim() });
        msg.textContent = res.message;
        input.value = '';
      } catch (err) {
        msg.textContent = err.message;
      } finally {
        save.disabled = false;
      }
    });

    target.replaceChildren(back, form, msg);
  }

  async function showOltManagement() {
    const title = 'Manajemen OLT';
    const target = open(title);
    const form = element('form');
    const vendorField = element('label', 'Tipe OLT');
    const vendorSelect = element('select');
    vendorSelect.name = 'vendor';
    vendorSelect.add(new Option('HiOSO (EPON)', 'hioso'));
    vendorSelect.add(new Option('HSGQ-E04R (EPON)', 'hsgq'));
    vendorField.append(vendorSelect);
    form.append(vendorField);
    for (const [name, label, type, maxLength, required] of [
      ['name', 'Nama OLT', 'text', 80, true],
      ['host', 'Alamat IPv4', 'text', 15, true],
      ['community', 'Community SNMP baca', 'password', 128, true],
      ['port', 'Port UDP', 'number', null, true],
      ['adminUser', 'User Admin Web OLT (opsional, untuk restart)', 'text', 32, false],
      ['adminPassword', 'Password Admin Web OLT (opsional)', 'password', 64, false],
    ]) {
      const field = element('label', label);
      const input = element('input');
      Object.assign(input, { name, type, required: Boolean(required) });
      if (maxLength) input.maxLength = maxLength;
      if (name === 'host') input.placeholder = '192.168.0.100';
      if (name === 'community') input.autocomplete = 'new-password';
      if (name === 'port') Object.assign(input, { value: '161', min: '1', max: '65535', step: '1' });
      field.append(input);
      form.append(field);
    }
    const save = element('button', 'Tambah OLT', 'restart-button');
    const message = element('p');
    message.setAttribute('role', 'status');
    const list = element('div');
    const refresh = element('button', 'Perbarui status', 'restart-button');
    refresh.type = 'button';
    const back = element('button', 'Kembali ke Admin', 'restart-button');
    back.type = 'button';
    back.addEventListener('click', () => byId('admin-menu').click());
    form.append(save);
    target.replaceChildren(back, form, message, element('h3', 'OLT terdaftar'), refresh, list);

    async function reload() {
      try {
        const devices = await api('/api/admin/olts');
        const entries = element('ul', null, 'ops-items');
        for (const device of devices) {
          const item = element('li');
          const vendorTag = device.vendor === 'hsgq' ? 'HSGQ' : 'HiOSO';
          const state = device.polling ? 'Memeriksa SNMP…' : device.error ?? (device.updated ? 'SNMP aktif' : 'Menunggu polling');
          item.append(element('strong', device.name + ' [' + vendorTag + ']'), element('p', device.host + ':' + device.port + ' · ' + state));
          const remove = element('button', 'Hapus OLT', 'restart-button');
          remove.type = 'button';
          remove.setAttribute('aria-label', 'Hapus OLT ' + device.name);
          remove.addEventListener('click', async () => {
            if (!window.confirm('Hapus ' + device.name + ' (' + device.host + ') dari daftar pemantauan?')) return;
            remove.disabled = true;
            try {
              const result = await api('/api/admin/olts', { action: 'remove', host: device.host });
              message.textContent = result.message;
              await reload();
            } catch (error) {
              message.textContent = error.message;
              remove.disabled = false;
            }
          });
          item.append(remove);
          entries.append(item);
        }
        list.replaceChildren(devices.length ? entries : element('p', 'Belum ada OLT terdaftar.'));
      } catch (error) {
        message.textContent = error.message;
      }
    }

    refresh.addEventListener('click', reload);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      save.disabled = true;
      try {
        const result = await api('/api/admin/olts', { action: 'add', ...Object.fromEntries(new FormData(form)) });
        message.textContent = result.message;
        form.reset();
        await reload();
      } catch (error) {
        message.textContent = error.message;
      } finally {
        save.disabled = false;
      }
    });
    await reload();
  }

  const shownTime = value => value == null ? 'Belum teramati' : time(value);

  function clientFacts(client) {
    const ppp = client.pppoe;
    const facts = [
      ['OLT', client.source.name + ' · ' + client.source.host],
      ['Grup PON SNMP', client.index.split('.').slice(0, -1).join('.') || '—'],
      ['Status ONU', (client.status ?? 'Tidak diketahui') + (client.stale ? ' · Data lama' : '')],
      ['Redaman', client.rx == null ? 'Belum terukur' : client.rx.toLocaleString('id-ID') + ' dBm'],
      ['Offline teramati sejak', shownTime(client.observation?.offline_since)],
      ['Terakhir teramati online', shownTime(client.observation?.last_online)],
      ['Sesi PPPoE', ppp?.username ? [ppp.username, ppp.address, ppp.uptime].filter(Boolean).join(' · ')
        : ppp?.state === 'ambiguous' ? 'MAC PPPoE ambigu' : 'Belum ada sesi yang cocok'],
      ['Sampel OLT', shownTime(client.sampledAt)],
    ];
    const list = element('dl', null, 'client-facts');
    for (const [name, value] of facts) {
      const field = element('div');
      field.append(element('dt', name), element('dd', value));
      list.append(field);
    }
    return list;
  }

  function createGenieAcsPanel(row) {
    const box = element('section', null, 'genieacs-box');
    const head = element('div', null, 'genieacs-head');
    const heading = element('h3', 'Modem Wi-Fi & Klien (GenieACS)');
    const resummonBtn = element('button', '🔄 Summon Ulang', 'restart-button');
    resummonBtn.type = 'button';
    head.append(heading, resummonBtn);
    const body = element('div');
    body.append(element('p', 'Menghubungi modem (auto-summon GenieACS)…', 'genieacs-meta'));
    box.replaceChildren(head, body);

    async function loadModem(force = false, notice = '') {
      resummonBtn.disabled = true;
      body.replaceChildren(element('p', notice || (force ? 'Mengirim ulang summon ke modem…' : 'Menghubungi modem (auto-summon GenieACS)…'), 'genieacs-meta'));
      try {
        const res = await api('/api/genieacs/device?' + new URLSearchParams({
          host: row.source.host,
          mac: row.mac,
          index: row.index,
          summon: '1',
          force: force ? '1' : '0',
        }));
        if (!res.configured) {
          box.hidden = true;
          return;
        }
        box.hidden = false;
        if (!res.found || !res.device) {
          body.replaceChildren(element('p', 'Modem belum terdaftar atau belum terhubung ke GenieACS (TR-069).', 'genieacs-meta'));
          return;
        }
        const dev = res.device;
        const statusText = res.summonResult?.live ? 'Realtime (Summon OK)'
          : res.summonResult?.cached ? 'Data terbaru (<15 detik)'
          : res.summonResult?.queued ? 'Antrean (menunggu Inform modem)'
          : 'Data terakhir tersimpan';
        const info = element('p', [
          [dev.manufacturer, dev.productClass, dev.serialNumber].filter(Boolean).join(' · '),
          statusText,
          dev.lastInform ? 'Inform ' + time(dev.lastInform) : null,
        ].filter(Boolean).join(' · '), 'genieacs-meta');

        const summary = element('dl', null, 'client-facts');
        const addStat = (k, v) => {
          const item = element('div');
          item.append(element('dt', k), element('dd', v));
          summary.append(item);
        };
        addStat('SSID Wi-Fi saat ini', dev.ssid || '—');
        addStat('User aktif terhubung', String(dev.activeClientsCount ?? 0) + ' perangkat');

        const clientList = element('ul', null, 'genieacs-clients');
        for (const c of dev.clients || []) {
          const detail = [
            c.name || 'Perangkat',
            c.ip || null,
            c.mac || null,
            c.iface || null,
            c.rssi != null ? c.rssi + ' dBm' : null,
          ].filter(Boolean).join(' · ');
          clientList.append(element('li', detail));
        }
        const clientsView = (dev.clients?.length)
          ? clientList
          : element('p', dev.activeClientsCount > 0
              ? 'Modem melaporkan ' + dev.activeClientsCount + ' perangkat aktif, namun detail daftar Host belum dikirim firmware modem.'
              : 'Belum ada perangkat aktif tercatat.', 'genieacs-meta');

        const form = element('form', null, 'genieacs-wifi-form');
        const ssidLabel = element('label', 'Ubah Nama Wi-Fi (SSID)');
        const ssidInput = element('input');
        Object.assign(ssidInput, { type: 'text', maxLength: 32, value: dev.ssid || '', placeholder: 'Nama SSID baru' });
        ssidLabel.append(ssidInput);

        const passLabel = element('label', 'Password Wi-Fi Baru (8–63 karakter, kosongkan jika tidak diubah)');
        const passRow = element('div', null, 'genieacs-wifi-row');
        const passInput = element('input');
        Object.assign(passInput, { type: 'password', minLength: 8, maxLength: 63, autocomplete: 'new-password', placeholder: 'Minimal 8 karakter' });
        const toggleBtn = element('button', 'Lihat', 'restart-button');
        toggleBtn.type = 'button';
        toggleBtn.onclick = () => {
          const show = passInput.type === 'password';
          passInput.type = show ? 'text' : 'password';
          toggleBtn.textContent = show ? 'Sembunyi' : 'Lihat';
        };
        passRow.append(passInput, toggleBtn);
        passLabel.append(passRow);

        const saveBtn = element('button', 'Simpan Wi-Fi', 'restart-button');
        saveBtn.type = 'submit';
        const statusMsg = element('p', notice || '', 'genieacs-meta');
        statusMsg.setAttribute('role', 'status');
        form.append(ssidLabel, passLabel, saveBtn, statusMsg);

        form.onsubmit = async (event) => {
          event.preventDefault();
          const newSsid = ssidInput.value.trim();
          const newPass = passInput.value;
          if (!newSsid && !newPass) {
            statusMsg.textContent = 'Isi SSID baru atau Password baru terlebih dahulu.';
            return;
          }
          if (newPass && (newPass.length < 8 || newPass.length > 63)) {
            statusMsg.textContent = 'Password Wi-Fi harus 8 sampai 63 karakter.';
            return;
          }
          saveBtn.disabled = true;
          statusMsg.textContent = 'Mengirim perubahan Wi-Fi ke modem…';
          try {
            const out = await api('/api/genieacs/wifi', {
              host: row.source.host,
              mac: row.mac,
              index: row.index,
              ssid: newSsid || undefined,
              password: newPass || undefined,
            });
            passInput.value = '';
            const doneMsg = out.message || 'Pengaturan Wi-Fi dikirim.';
            statusMsg.textContent = doneMsg;
            if (out.live) void loadModem(true, doneMsg);
          } catch (err) {
            statusMsg.textContent = err.message || 'Gagal mengubah pengaturan Wi-Fi.';
          } finally {
            saveBtn.disabled = false;
          }
        };

        body.replaceChildren(info, summary, clientsView, form);
      } catch (err) {
        body.replaceChildren(element('p', err.message || 'Gagal menghubungi GenieACS.', 'genieacs-meta'));
      } finally {
        resummonBtn.disabled = false;
      }
    }

    resummonBtn.onclick = () => void loadModem(true);
    void loadModem(false);
    return box;
  }

  async function showHistory(row, back) {
    const target = open('Detail Pelanggan');
    const identity = element('p', (row.name || row.mac) + ' · ' + row.mac + ' · ' + row.source.name);
    const facts = element('div');
    const actions = element('div', null, 'client-actions');
    const genieBox = createGenieAcsPanel(row);
    let currentDays = '1';
    const rangeBar = element('div', null, 'range-pills client-range-pills');
    const rangeButtons = new Map();
    for (const [val, label] of [['hour', '1 Jam'], ['1', '24 Jam (Harian)'], ['7', '7 Hari']]) {
      const btn = element('button', label, 'range-pill');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(val === currentDays));
      btn.addEventListener('click', () => {
        if (currentDays === val) return;
        currentDays = val;
        for (const [k, b] of rangeButtons) b.setAttribute('aria-pressed', String(k === val));
        void update();
      });
      rangeButtons.set(val, btn);
      rangeBar.append(btn);
    }
    const result = element('div');
    target.replaceChildren(identity, facts, actions, genieBox, rangeBar, result);
    if (back) {
      const returnButton = element('button', 'Kembali ke kandidat', 'restart-button');
      returnButton.type = 'button';
      returnButton.onclick = back;
      target.prepend(returnButton);
    }
    async function update() {
      const days = currentDays;
      const windowMs = days === 'hour' ? 3600000 : Number(days) * 86400000;
      result.replaceChildren(element('p', 'Memuat riwayat…'));
      try {
        const { client, history: data, actions: activity } = await api('/api/onu/detail?' + new URLSearchParams({
          host: row.source.host, mac: row.mac, index: row.index, days,
        }));
        if (currentDays !== days) return;
        facts.replaceChildren(clientFacts(client));
        if (client.duplicate) facts.append(element('p', 'MAC ganda di OLT ini. Detail menggunakan registrasi ONU yang dipilih.'));
        actions.replaceChildren();
        if (!client.stale) {
          if (client.status === 'Online') {
            const restartArea = element('span');
            setRestartAction(restartArea, client);
            actions.append(restartArea);
          }
          if (client.status === 'Offline') deleteButton(actions, client);
        }
        const observations = data.filter(point => point.status);
        const changes = observations.filter((point, index) => index && point.status !== observations[index - 1].status)
          .map(point => ({ at: point.at, text: 'ONU teramati ' + point.status.toLowerCase() }));
        const outcomes = { sent:'Perintah diterima', rejected:'Ditolak', uncertain:'Hasil belum pasti', request:'Permintaan tercatat' };
        const timeline = [...changes, ...(activity ?? []).map(event => ({
          at: event.at,
          text: (event.operation === 'delete' ? 'Hapus ONU'
            : event.operation === 'wifi' ? 'Ubah Wi-Fi'
            : event.operation === 'rename' ? 'Ubah Nama'
            : 'Restart Modem') + ' · ' + event.username +
            ' · ' + (outcomes[event.outcome] ?? event.outcome) + (event.recovery === 'online' ? ' · Kembali online' : ''),
        }))].sort((a, b) => b.at - a.at).slice(0, 30);

        const rangeLabel = days === '7' ? '7 hari terakhir' : days === 'hour' ? '1 jam terakhir' : '24 jam terakhir (Harian)';
        const pppUser = client.pppoe?.username;
        const trafficChart = window.nmsCharts.renderAreaChart({
          title: 'Trafik Pemakaian Pelanggan',
          subtitle: (pppUser ? 'PPPoE: ' + pppUser + ' · ' : '') + rangeLabel + ' (sentuh/arahkan ke grafik untuk detail)',
          data,
          series: [
            { key: 'tx', short: 'Unduh', label: 'Unduh (Download)', color: '#2563eb' },
            { key: 'upload', short: 'Unggah', label: 'Unggah (Upload)', color: '#0d9488' },
          ],
          windowMs,
          height: 235,
          rawBps: true,
          unit: 'Mbps',
          kpiMode: 'traffic',
          gapBreakMs: 12 * 60000,
        });
        const rxChart = window.nmsCharts.renderAreaChart({
          title: 'Redaman Optik (RX)',
          subtitle: 'Hijau > −25 dBm · Kuning −25 s.d −27 dBm · Merah ≤ −27 dBm',
          data,
          series: [
            { key: 'rx', short: 'Redaman', label: 'Redaman Optik', color: '#4f46e5' },
          ],
          windowMs,
          height: 205,
          rawBps: false,
          unit: 'dBm',
          kpiMode: 'optical',
          gapBreakMs: 12 * 60000,
        });
        result.replaceChildren(
          trafficChart,
          rxChart,
          element('h3', 'Lini masa'),
          items(timeline, event => time(event.at) + ' · ' + event.text, 'Belum ada perubahan status tercatat.'),
        );
      } catch (error) { result.replaceChildren(element('p', error.message)); }
    }
    await update();
  }

  function openRenameDialog(row, onRenamed) {
    const target = open('Ubah Nama Pelanggan');
    const ponText = row.index ? ' · Index ' + row.index : '';
    const info = element('p', (row.name || 'Tanpa Nama') + ' · ' + row.mac + ' · ' + row.source.name + ponText);
    const form = element('form');
    const label = element('label', 'Nama Baru di OLT (maks. 30 karakter)');
    const input = element('input');
    Object.assign(input, {
      type: 'text',
      name: 'name',
      required: true,
      maxLength: 30,
      value: row.name || '',
      placeholder: 'Masukkan nama pelanggan baru',
      autocomplete: 'off',
      spellcheck: false,
    });
    label.append(input);
    const hint = element('p', 'Perubahan langsung disimpan ke OLT dan diperbarui di dashboard.', 'genieacs-meta');
    const actionsRow = element('div', null, 'client-actions');
    const submit = element('button', 'Simpan Nama', 'restart-button');
    submit.type = 'submit';
    const cancelBtn = element('button', 'Batal', 'restart-button');
    cancelBtn.type = 'button';
    cancelBtn.onclick = () => { if (dialog.open) dialog.close(); };
    actionsRow.append(submit, cancelBtn);
    const status = element('p');
    status.setAttribute('role', 'status');
    form.append(label, hint, actionsRow, status);
    target.replaceChildren(info, form);
    setTimeout(() => { input.focus(); input.select(); }, 20);

    form.addEventListener('submit', async event => {
      event.preventDefault();
      const nextName = input.value.trim();
      if (!nextName || nextName.length > 30) {
        status.textContent = 'Isi nama baru 1–30 karakter.';
        return;
      }
      submit.disabled = true;
      cancelBtn.disabled = true;
      input.disabled = true;
      status.textContent = 'Menyimpan nama baru ke OLT ' + row.source.name + '…';
      try {
        const res = await api('/api/onu/rename', {
          host: row.source.host,
          index: row.index,
          mac: row.mac,
          name: nextName,
        });
        status.textContent = res.message || 'Nama berhasil diubah.';
        onRenamed?.(res.name || nextName);
        setTimeout(() => {
          if (dialog.open && byId('ops-title').textContent === 'Ubah Nama Pelanggan') {
            dialog.close();
          }
        }, 600);
      } catch (err) {
        status.textContent = err.message || 'Gagal mengubah nama ONU.';
        submit.disabled = false;
        cancelBtn.disabled = false;
        input.disabled = false;
        input.focus();
      }
    });
  }

  function historyButton(cell, row, onRenamed) {
    let wrap = cell.querySelector('.client-row-actions');
    if (!row.mac) { wrap?.remove(); return; }
    if (!wrap) {
      wrap = element('div', null, 'client-row-actions');
      cell.append(wrap);
    }
    let detailBtn = wrap.querySelector('.history-button');
    if (!detailBtn) {
      detailBtn = element('button', 'Detail Pelanggan', 'restart-button history-button');
      detailBtn.type = 'button';
      wrap.append(detailBtn);
    }
    detailBtn.onclick = () => void showHistory(row);

    let renameBtn = wrap.querySelector('.rename-button');
    if (row.source?.directRestart) {
      if (!renameBtn) {
        renameBtn = element('button', 'Ubah Nama', 'restart-button rename-button');
        renameBtn.type = 'button';
        wrap.append(renameBtn);
      }
      renameBtn.onclick = () => openRenameDialog(row, onRenamed);
    } else {
      renameBtn?.remove();
    }
  }

  function offlinePonLabel(index) {
    const str = String(index ?? '');
    if (/^\d+$/.test(str)) {
      const p = (Number(str) >>> 8) & 0xFF;
      return p >= 1 ? 'PON ' + p : null;
    }
    const m = /^\d+\.(\d+)\.\d+$/.exec(str);
    return m ? 'PON ' + m[1] : null;
  }

  async function showOffline(initialDays = '7', initialOlt = 'all') {
    const target = open('ONU Lama Offline');
    const subtitle = element('p', 'Durasi dihitung sejak NMS mengamati ONU offline secara berkelanjutan.', 'genieacs-meta');
    const kpiRow = element('div', null, 'alarm-kpis');
    const filterRow = element('div', null, 'alarm-filters');

    const oltLabel = element('label', 'Filter OLT');
    const oltSelect = element('select');
    oltSelect.add(new Option('Semua OLT', 'all'));
    oltLabel.append(oltSelect);

    const durLabel = element('label', 'Durasi offline teramati');
    const threshold = element('select');
    for (const days of [7, 14, 30]) threshold.add(new Option('Minimal ' + days + ' hari', String(days)));
    threshold.add(new Option('Semua yang terpantau offline', '0'));
    threshold.value = initialDays;
    durLabel.append(threshold);

    const searchLabel = element('label', 'Cari pelanggan');
    const searchInput = element('input');
    Object.assign(searchInput, { type: 'search', placeholder: 'Nama, MAC, atau OLT…' });
    searchLabel.append(searchInput);

    filterRow.append(oltLabel, durLabel, searchLabel);
    const result = element('div');
    target.replaceChildren(subtitle, kpiRow, filterRow, result);

    let selectedOlt = initialOlt;
    let currentCandidates = [];
    let currentExcluded = [];

    function renderKpiCard(label, value, cls) {
      const box = element('div', null, 'alarm-kpi ' + cls);
      box.append(element('span', label), element('strong', String(value)));
      return box;
    }

    function renderList() {
      const now = Date.now();
      const q = searchInput.value.trim().toLowerCase();
      const scoped = currentCandidates.filter(row => {
        if (selectedOlt !== 'all' && row.source.host !== selectedOlt) return false;
        if (q && ![row.name, row.mac, row.source.name, row.source.host].filter(Boolean).join(' ').toLowerCase().includes(q)) return false;
        return true;
      });

      const days30 = scoped.filter(r => (now - r.observation.offline_since) >= 30 * 86400000).length;
      const days7to29 = scoped.filter(r => {
        const d = (now - r.observation.offline_since) / 86400000;
        return d >= 7 && d < 30;
      }).length;
      const affectedOlts = new Set(scoped.map(r => r.source.host)).size;

      kpiRow.replaceChildren(
        renderKpiCard('Total Kandidat', scoped.length, 'is-blue'),
        renderKpiCard('≥ 30 Hari', days30, 'is-red'),
        renderKpiCard('7–29 Hari', days7to29, 'is-amber'),
        renderKpiCard('OLT Terdampak', affectedOlts, 'is-green')
      );

      if (!scoped.length) {
        const emptyMsg = currentCandidates.length
          ? 'Tidak ada ONU yang cocok dengan filter OLT atau pencarian.'
          : 'Belum ada ONU yang memenuhi durasi ini.';
        result.replaceChildren(element('p', emptyMsg, 'genieacs-meta'));
      } else {
        const byOlt = new Map();
        for (const row of scoped) {
          const h = row.source.host;
          if (!byOlt.has(h)) byOlt.set(h, { name: row.source.name, host: h, items: [] });
          byOlt.get(h).items.push(row);
        }
        const sortedGroups = [...byOlt.values()].sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name));
        const frag = document.createDocumentFragment();

        for (const grp of sortedGroups) {
          grp.items.sort((a, b) => (a.observation.offline_since ?? 0) - (b.observation.offline_since ?? 0));
          const gHead = element('div', null, 'alarm-group-head');
          gHead.append(
            element('span', grp.name + ' · ' + grp.host),
            element('small', grp.items.length + ' ONU offline')
          );
          const stack = element('div', null, 'alarm-list');

          for (const row of grp.items) {
            const elapsedMs = Math.max(0, now - row.observation.offline_since);
            const hours = Math.floor(elapsedMs / 3600000);
            const totalDays = Math.floor(hours / 24);
            const durText = hours < 1 ? 'Kurang dari 1 jam' : totalDays + ' hari ' + (hours % 24) + ' jam';
            const cardAccent = totalDays >= 30 ? 'is-active' : totalDays >= 7 ? 'is-stale-down' : '';
            const badgeCls = totalDays >= 30 ? 'b-active' : totalDays >= 7 ? 'b-stale' : 'b-onu';

            const card = element('article', null, 'alarm-card ' + cardAccent);
            const top = element('div', null, 'alarm-card-top');
            const titleWrap = element('div', null, 'alarm-card-title');
            titleWrap.append(element('span', durText, 'alarm-badge ' + badgeCls));
            const ponLabel = offlinePonLabel(row.index);
            if (ponLabel) titleWrap.append(element('span', ponLabel, 'alarm-badge b-olt'));
            if (row.duplicate) titleWrap.append(element('span', 'MAC Ganda', 'alarm-badge b-mass'));
            titleWrap.append(element('strong', row.name || row.mac));
            top.append(titleWrap);

            const detail = element('p', row.mac + ' · ' + row.source.name, 'alarm-card-detail');
            const meta = element('p', 'Terakhir online: ' + shownTime(row.observation.last_online) +
              ' · Offline sejak: ' + shownTime(row.observation.offline_since), 'alarm-card-meta');

            const actRow = element('div', null, 'alarm-card-actions');
            const detailsBtn = element('button', 'Detail Pelanggan', 'restart-button');
            detailsBtn.type = 'button';
            detailsBtn.onclick = () => void showHistory(row, () => void showOffline(threshold.value, selectedOlt));
            actRow.append(detailsBtn);
            deleteButton(actRow, row);

            card.append(top, detail, meta, actRow);
            stack.append(card);
          }
          frag.append(gHead, stack);
        }
        result.replaceChildren(frag);
      }

      if (currentExcluded.length) {
        result.append(element('p', 'Menunggu data terbaru dari ' + currentExcluded.join(', ') + '.', 'genieacs-meta'));
      }
    }

    async function update() {
      const days = threshold.value;
      result.replaceChildren(element('p', 'Memuat kandidat…'));
      try {
        const { candidates, excluded } = await api('/api/admin/offline-onus?days=' + days);
        if (threshold.value !== days) return;
        currentCandidates = Array.isArray(candidates) ? candidates : [];
        currentExcluded = Array.isArray(excluded) ? excluded : [];

        const oltCounts = new Map();
        for (const r of currentCandidates) {
          const prev = oltCounts.get(r.source.host) || { name: r.source.name, host: r.source.host, count: 0 };
          prev.count += 1;
          oltCounts.set(r.source.host, prev);
        }
        const opts = [new Option('Semua OLT (' + currentCandidates.length + ')', 'all')];
        for (const info of [...oltCounts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))) {
          opts.push(new Option(info.name + ' (' + info.count + ')', info.host));
        }
        oltSelect.replaceChildren(...opts);
        if (![...oltCounts.keys()].includes(selectedOlt)) selectedOlt = 'all';
        oltSelect.value = selectedOlt;

        renderList();
      } catch (error) {
        result.replaceChildren(element('p', error.message));
      }
    }

    oltSelect.addEventListener('change', () => {
      selectedOlt = oltSelect.value;
      renderList();
    });
    threshold.addEventListener('change', update);
    searchInput.addEventListener('input', renderList);
    await update();
  }
  byId('offline-menu').addEventListener('click', () => void showOffline());

  function deleteButton(cell, row) {
    let button = cell.querySelector('.delete-onu');
    if (!isAdmin || row.status !== 'Offline' || !row.mac || !row.source.directRestart) {
      button?.remove();
      return;
    }
    if (!button) {
      button = element('button', 'Hapus ONU', 'restart-button delete-onu');
      button.type = 'button';
      cell.append(button);
    }
    button.onclick = () => {
      const target = open('Hapus ONU dari OLT');
      const form = element('form');
      const label = element('label', 'Ketik ulang MAC ' + row.mac);
      const input = element('input');
      Object.assign(input, { required: true, maxLength: 17, autocomplete: 'off', spellcheck: false });
      label.append(input);
      const submit = element('button', 'Hapus dari OLT', 'restart-button delete-onu');
      const status = element('p');
      status.setAttribute('role', 'status');
      submit.disabled = true;
      input.addEventListener('input', () => { submit.disabled = input.value.trim().toUpperCase() !== row.mac; });
      form.append(label, submit, status);
      target.replaceChildren(
        element('p', [row.name, row.mac, row.source.name, row.source.host].filter(Boolean).join(' · ')),
        element('p', 'Registrasi ONU akan dihapus dari OLT. Daftarkan ulang ONU jika perlu digunakan kembali.'),
        form,
      );
      form.addEventListener('submit', async event => {
        event.preventDefault();
        if (submit.disabled || input.value.trim().toUpperCase() !== row.mac) return;
        submit.disabled = true;
        input.disabled = true;
        status.textContent = 'Memeriksa status dan menghapus dari OLT…';
        try {
          const result = await api('/api/onu/delete', { host: row.source.host, index: row.index,
            mac: row.mac, action: 'delete', confirmation: input.value.trim().toUpperCase() });
          status.textContent = result.message;
        } catch (error) {
          status.textContent = error.message || 'Hasil belum terkonfirmasi. Periksa daftar ONU di OLT.';
        }
      });
    };
  }

  async function start(load) {
    const auth = byId('auth-dialog');
    const form = byId('auth-form');
    const submit = byId('auth-submit');
    const result = byId('auth-result');
    const pinSection = byId('pin-section');
    const pinInput = byId('pin-input');
    const pinSubmit = byId('pin-submit');
    const pinResult = byId('pin-result');
    const switchToPass = byId('switch-to-pass');
    const switchToPin = byId('switch-to-pin');
    const setupPinLabel = byId('setup-pin-label');
    let setup = false;
    auth.addEventListener('cancel', event => event.preventDefault());

    if (switchToPass) switchToPass.onclick = () => {
      if (pinSection) pinSection.hidden = true;
      form.hidden = false;
    };
    if (switchToPin) switchToPin.onclick = () => {
      if (pinSection) pinSection.hidden = false;
      form.hidden = true;
      if (pinInput) pinInput.focus();
    };
    if (pinSubmit) pinSubmit.onclick = async () => {
      const pin = pinInput ? pinInput.value.trim() : '';
      if (!pin) return;
      if (pinResult) pinResult.textContent = 'Memverifikasi PIN…';
      try {
        await api('/api/pin/login', { pin });
        await enter();
      } catch (err) {
        if (pinResult) pinResult.textContent = err.message;
      }
    };

    const enter = async () => {
      const state = await api('/api/session');
      setup = state.setup;
      if (!state.user) {
        byId('auth-title').textContent = setup ? 'Buat akun admin' : 'Masuk ke NMS';
        submit.textContent = setup ? 'Buat admin' : 'Masuk';
        form.elements.password.autocomplete = setup ? 'new-password' : 'current-password';
        if (setupPinLabel) setupPinLabel.hidden = !setup;
        if (state.hasPin && !setup) {
          if (pinSection) pinSection.hidden = false;
          form.hidden = true;
          if (switchToPin) switchToPin.hidden = false;
        } else {
          if (pinSection) pinSection.hidden = true;
          form.hidden = false;
          if (switchToPin) switchToPin.hidden = true;
        }
        if (!auth.open) auth.showModal();
        return;
      }
      form.reset();
      if (auth.open) auth.close();
      byId('session-user').textContent = state.user.username;
      isAdmin = state.user.role === 'admin';
      byId('admin-menu').hidden = !isAdmin;
      byId('offline-menu').hidden = !isAdmin;
      byId('operations-menu').hidden = false;
      if ('Notification' in window && 'serviceWorker' in navigator) {
        if (Notification.permission === 'default') {
          Notification.requestPermission().catch(() => {});
        }
        if (Notification.permission === 'granted') {
          navigator.serviceWorker.register('/nms-worker.js').then(registration => {
            notificationRegistration = registration;
          }).catch(() => {});
        }
      }
      void load();
      void refreshAlarms();
      setInterval(refreshAlarms, 10000);
    };
    form.addEventListener('submit', async event => {
      event.preventDefault();
      submit.disabled = true;
      try {
        await api(setup ? '/api/setup' : '/api/login', Object.fromEntries(new FormData(form)));
        await enter();
      } catch (error) { result.textContent = error.message; }
      finally { submit.disabled = false; }
    });
    byId('logout').onclick = async () => {
      try { await api('/api/logout', {}); location.reload(); }
      catch (error) { byId('session-user').textContent = error.message; }
    };
    try { await enter(); } catch (error) {
      result.textContent = error.message;
      auth.showModal();
    }
  }

  return { start, historyButton, deleteButton, api };
})();
