(() => {
  'use strict';
  const $ = (selector, root = document) => root.querySelector(selector);
  let csrfToken = '';
  let busyOrderIds = new Set();

  function setFeedback(element, message, type = '') {
    if (!element) return;
    element.textContent = message;
    element.className = `form-feedback${type ? ` ${type}` : ''}`;
  }
  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'Не удалось выполнить запрос.');
    return payload;
  }
  function formatDate(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value || '—';
    return new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
  }
  function node(tag, className = '', value = '') {
    const el = document.createElement(tag);
    if (className) el.className = className;
    el.textContent = value;
    return el;
  }
  function showDashboard(username) {
    $('#adminLoginSection').hidden = true;
    $('#adminDashboard').hidden = false;
    const eyebrow = $('.admin-lock span');
    if (eyebrow) eyebrow.textContent = username ? `SIGNED IN: ${username}` : 'ADMIN ONLY';
  }
  function showLogin() {
    $('#adminLoginSection').hidden = false;
    $('#adminDashboard').hidden = true;
    csrfToken = '';
  }
  function renderStats(orders) {
    const stats = $('#dashboardStats');
    stats.replaceChildren();
    const values = [
      ['ВСЕГО ЗАКАЗОВ', orders.length],
      ['В РАБОТЕ', orders.filter(order => order.status === 'В работе').length],
      ['НЕ ПРИНЯТЫ', orders.filter(order => order.status === 'Не принят').length]
    ];
    values.forEach(([label, value]) => {
      const card = node('div', 'stat-card');
      card.append(node('span', '', label), node('strong', '', String(value)));
      stats.append(card);
    });
  }
  function renderOrders(orders) {
    renderStats(orders);
    const body = $('#adminOrdersBody');
    body.replaceChildren();
    if (!orders.length) {
      const row = node('tr');
      const cell = node('td', 'table-empty', 'Пока нет ни одного заказа. Новые заявки появятся здесь автоматически.');
      cell.colSpan = 5;
      row.append(cell);
      body.append(row);
      return;
    }
    orders.forEach(order => {
      const row = node('tr');
      const orderCell = node('td');
      orderCell.append(node('div', 'table-order-id', order.id));
      const detailCell = node('td');
      detailCell.append(node('div', 'table-client-name', order.name), node('div', 'table-description', order.description));
      const budgetCell = node('td', '', order.budget);
      const statusCell = node('td');
      const select = document.createElement('select');
      select.className = 'status-select';
      select.setAttribute('aria-label', `Изменить статус заказа ${order.id}`);
      [
        ['Ожидает рассмотрения', 'Ожидает'],
        ['В работе', 'В работе'],
        ['Не принят', 'Не принят']
      ].forEach(([value, label]) => {
        const option = document.createElement('option');
        option.value = value;
        option.textContent = label;
        option.selected = order.status === value;
        select.append(option);
      });
      select.addEventListener('change', () => updateStatus(order.id, select, order.status));
      statusCell.append(select);
      const dateCell = node('td', 'table-date', formatDate(order.created_at));
      row.append(orderCell, detailCell, budgetCell, statusCell, dateCell);
      body.append(row);
    });
  }
  async function loadOrders() {
    const refresh = $('#refreshOrders');
    if (refresh) refresh.disabled = true;
    setFeedback($('#adminGlobalFeedback'), 'Обновляем список заказов…');
    try {
      const result = await api('/api/admin/orders');
      renderOrders(result.orders || []);
      setFeedback($('#adminGlobalFeedback'), 'Данные обновлены.', 'success');
    } catch (error) {
      setFeedback($('#adminGlobalFeedback'), error.message, 'error');
      if (error.message.includes('Требуется вход')) showLogin();
    } finally {
      if (refresh) refresh.disabled = false;
    }
  }
  async function updateStatus(orderId, select, previousStatus) {
    if (busyOrderIds.has(orderId)) return;
    const nextStatus = select.value;
    if (!['В работе', 'Не принят'].includes(nextStatus)) {
      select.value = previousStatus;
      return;
    }
    busyOrderIds.add(orderId);
    select.disabled = true;
    setFeedback($('#adminGlobalFeedback'), `Сохраняем статус заказа ${orderId}…`);
    try {
      await api(`/api/admin/orders/${encodeURIComponent(orderId)}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus, csrf: csrfToken })
      });
      setFeedback($('#adminGlobalFeedback'), `Статус заказа ${orderId} изменён на «${nextStatus}».`, 'success');
      await loadOrders();
    } catch (error) {
      select.value = previousStatus;
      setFeedback($('#adminGlobalFeedback'), error.message, 'error');
    } finally {
      busyOrderIds.delete(orderId);
      select.disabled = false;
    }
  }
  async function checkSession() {
    try {
      const state = await api('/api/admin/session');
      if (state.authenticated) {
        csrfToken = state.csrf;
        showDashboard('admin');
        await loadOrders();
      } else {
        showLogin();
      }
    } catch (_) {
      showLogin();
      setFeedback($('#adminLoginFeedback'), 'Не удалось связаться с сервером.', 'error');
    }
  }

  $('#adminLoginForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    const button = $('#adminLoginButton');
    const username = $('#adminUsername').value.trim();
    const password = $('#adminPassword').value;
    if (!username || !password) {
      setFeedback($('#adminLoginFeedback'), 'Введите логин и пароль.', 'error');
      return;
    }
    button.disabled = true;
    button.querySelector('span').textContent = 'Проверяем…';
    setFeedback($('#adminLoginFeedback'), 'Проверяем учётные данные…');
    try {
      const result = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ username, password }) });
      csrfToken = result.csrf;
      $('#adminPassword').value = '';
      showDashboard(result.username);
      await loadOrders();
    } catch (error) {
      setFeedback($('#adminLoginFeedback'), error.message, 'error');
    } finally {
      button.disabled = false;
      button.querySelector('span').textContent = 'Войти в панель';
    }
  });

  $('#refreshOrders')?.addEventListener('click', loadOrders);
  $('#adminLogout')?.addEventListener('click', async () => {
    const button = $('#adminLogout');
    button.disabled = true;
    try {
      await api('/api/admin/logout', { method: 'POST', body: JSON.stringify({ csrf: csrfToken }) });
      showLogin();
      setFeedback($('#adminLoginFeedback'), 'Вы вышли из панели управления.', 'success');
    } catch (error) {
      setFeedback($('#adminGlobalFeedback'), error.message, 'error');
    } finally {
      button.disabled = false;
    }
  });

  checkSession();
})();
