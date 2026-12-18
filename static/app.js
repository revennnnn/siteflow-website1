(() => {
  'use strict';

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const ACCESS_KEY = 'siteflow_customer_access_v1';
  let activeToken = '';
  let currentOrder = null;
  let toastTimer = null;

  const examples = {
    nova: {
      number: '01 / 03', category: 'ИНТЕРНЕТ-МАГАЗИН', title: 'NOVA — предметы для дома',
      description: 'Концепт интернет-магазина предметов для современного интерьера. Акцент на каталоге, атмосфере бренда и крупных визуальных акцентах.',
      goals: 'Продажа товаров', style: 'Минимализм / editorial', blocks: 'Главная · Каталог · Карточка товара',
      preview: `<div class="work-art art-nova"><div class="work-browser-bar"><span></span><span></span><span></span><b>nova.store</b></div><div class="nova-nav">NOVA<span>STUDIO</span><i>SHOP&nbsp;&nbsp; JOURNAL&nbsp;&nbsp; ABOUT</i></div><div class="nova-title">Objects<br>for <em>living.</em></div><div class="nova-stamp">NEW<br>COLLECTION<br>№ 06</div><div class="nova-object object-one"></div><div class="nova-object object-two"></div><div class="nova-foot">LESS, BUT BETTER. <span>EXPLORE COLLECTION ↗</span></div></div>`
    },
    atelier: {
      number: '02 / 03', category: 'ПОРТФОЛИО', title: 'ATELIER — студия дизайна',
      description: 'Визуальная концепция сайта творческой студии. Сдержанная палитра, выразительная типографика и акцент на кейсах.',
      goals: 'Презентация услуг', style: 'Арт-дирекшн / editorial', blocks: 'Главная · Проекты · О студии',
      preview: `<div class="work-art art-atelier"><div class="atelier-top">ATELIER<span>CREATIVE STUDIO</span></div><div class="atelier-big">Shape<br>your <i>story.</i></div><div class="atelier-photo"><div class="atelier-sun"></div><div class="atelier-arch"></div><div class="atelier-person"></div></div><div class="atelier-bottom">INDEPENDENT DESIGN PRACTICE&nbsp;&nbsp; © 2026</div></div>`
    },
    fitlab: {
      number: '03 / 03', category: 'САЙТ УСЛУГ', title: 'FITLAB — фитнес-клуб',
      description: 'Энергичный сайт для фитнес-пространства. Чёткая подача преимуществ, расписания и записи на тренировку.',
      goals: 'Запись на тренировки', style: 'Спортивный / контрастный', blocks: 'Главная · Направления · Расписание',
      preview: `<div class="work-art art-fitlab"><div class="fit-top">FITLAB<span>TRAIN DIFFERENT</span></div><div class="fit-main">MOVE<br><i>FORWARD.</i></div><div class="fit-circle"></div><div class="fit-tag">YOUR<br>STRONGER<br>SELF</div><div class="fit-bottom"><span>01 / 04</span><span>START YOUR JOURNEY ↗</span></div></div>`
    }
  };

  function safeStorageGet(key) {
    try { return window.localStorage.getItem(key) || ''; } catch (_) { return ''; }
  }
  function safeStorageSet(key, value) {
    try { window.localStorage.setItem(key, value); } catch (_) { /* Link remains available in the current page. */ }
  }
  function setFeedback(element, message, type = '') {
    if (!element) return;
    element.textContent = message;
    element.className = `form-feedback${type ? ` ${type}` : ''}`;
  }
  function showToast(message) {
    const toast = $('#toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove('is-visible'), 2600);
  }
  async function api(path, options = {}) {
    const response = await fetch(path, {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'Не удалось выполнить запрос. Попробуйте ещё раз.');
    return payload;
  }
  function normalizeToken(raw) {
    let value = String(raw || '').trim();
    const match = value.match(/#orders\/([^\s]+)/i);
    if (match) {
      try { value = decodeURIComponent(match[1]); } catch (_) { value = match[1]; }
    }
    return value.replace(/^['"]|['"]$/g, '').trim();
  }
  function tokenFromHash() {
    const match = window.location.hash.match(/^#orders\/([^/?#]+)/i);
    if (!match) return '';
    try { return decodeURIComponent(match[1]); } catch (_) { return match[1]; }
  }
  function secureOrderUrl(token) {
    return `${window.location.origin}/#orders/${encodeURIComponent(token)}`;
  }
  function formatDate(value) {
    if (!value) return '—';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(date);
  }
  function createElement(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }
  async function copyText(value) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(value);
      } else {
        const field = document.createElement('textarea');
        field.value = value;
        field.setAttribute('readonly', '');
        field.className = 'copy-buffer';
        document.body.appendChild(field);
        field.select();
        const ok = document.execCommand('copy');
        field.remove();
        if (!ok) throw new Error('copy failed');
      }
      showToast('Ссылка скопирована');
    } catch (_) {
      showToast('Не удалось скопировать. Выделите ссылку вручную.');
    }
  }

  function setPage(page, options = {}) {
    const allowed = ['home', 'examples', 'orders'];
    const target = allowed.includes(page) ? page : 'home';
    $$('[data-page]').forEach(section => { section.hidden = section.dataset.page !== target; });
    $$('[data-nav]').forEach(link => link.classList.toggle('is-active', link.dataset.nav === target));
    $('#mainNav')?.classList.remove('is-open');
    $('#menuToggle')?.setAttribute('aria-expanded', 'false');
    if (options.updateHash !== false && !options.keepTokenHash) {
      const nextHash = `#${target}`;
      if (window.location.hash !== nextHash) window.history.replaceState(null, '', nextHash);
    }
    if (target === 'orders') {
      const tokenInHash = tokenFromHash();
      const stored = tokenInHash || safeStorageGet(ACCESS_KEY);
      if (tokenInHash) safeStorageSet(ACCESS_KEY, tokenInHash);
      if (stored) {
        activeToken = stored;
        $('#accessToken').value = stored;
        loadCustomerOrder(stored, { silent: true });
      } else {
        $('#customerOrderCard').hidden = true;
        $('#orderLookupBlock').hidden = false;
      }
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function initNavigation() {
    $('#mainNav')?.setAttribute('id', 'mainNav');
    $$('[data-nav]').forEach(link => link.addEventListener('click', event => {
      event.preventDefault();
      setPage(link.dataset.nav);
    }));
    $$('[data-scroll-order]').forEach(link => link.addEventListener('click', event => {
      event.preventDefault();
      setPage('home');
      window.setTimeout(() => $('#orderFormSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50);
    }));
    $('#menuToggle')?.addEventListener('click', () => {
      const nav = $('#mainNav');
      const open = nav.classList.toggle('is-open');
      $('#menuToggle').setAttribute('aria-expanded', String(open));
    });
    window.addEventListener('hashchange', () => {
      const token = tokenFromHash();
      if (token) {
        safeStorageSet(ACCESS_KEY, token);
        activeToken = token;
        setPage('orders', { updateHash: false, keepTokenHash: true });
        return;
      }
      const page = window.location.hash.replace('#', '').split('/')[0] || 'home';
      setPage(page, { updateHash: false });
    });
    const token = tokenFromHash();
    const page = token ? 'orders' : (window.location.hash.replace('#', '').split('/')[0] || 'home');
    setPage(page, { updateHash: false, keepTokenHash: Boolean(token) });
  }

  function initOrderForm() {
    const form = $('#orderForm');
    if (!form) return;
    form.addEventListener('submit', async event => {
      event.preventDefault();
      const feedback = $('#formFeedback');
      const button = $('#submitOrder');
      const name = $('#customerName').value.trim();
      const description = $('#projectDescription').value.trim();
      const budget = $('#projectBudget').value.trim();
      if (!name || !description || !budget) {
        setFeedback(feedback, 'Заполните имя, описание сайта и бюджет.', 'error');
        return;
      }
      if (name.length > 80 || description.length > 5000 || budget.length > 100) {
        setFeedback(feedback, 'Проверьте длину введённых данных.', 'error');
        return;
      }
      button.disabled = true;
      button.querySelector('span').textContent = 'Отправляем…';
      setFeedback(feedback, 'Сохраняем вашу заявку…');
      try {
        const result = await api('/api/orders', {
          method: 'POST',
          body: JSON.stringify({ name, description, budget, website: form.elements.website.value })
        });
        activeToken = result.access_token;
        safeStorageSet(ACCESS_KEY, activeToken);
        currentOrder = result.order;
        form.reset();
        setFeedback(feedback, 'Заявка успешно создана. Персональная ссылка открывает доступ только к вашему заказу.', 'success');
        showToast('Заявка успешно отправлена');
        window.history.replaceState(null, '', `#orders/${encodeURIComponent(activeToken)}`);
        setPage('orders', { updateHash: false, keepTokenHash: true });
        await loadCustomerOrder(activeToken, { silent: true });
      } catch (error) {
        setFeedback(feedback, error.message, 'error');
      } finally {
        button.disabled = false;
        button.querySelector('span').textContent = 'Отправить заявку';
      }
    });
  }

  function renderCustomerOrder(order, token) {
    currentOrder = order;
    const container = $('#customerOrderCard');
    container.replaceChildren();
    container.hidden = false;
    $('#orderLookupBlock').hidden = true;

    const card = createElement('div', 'customer-order');
    const head = createElement('div', 'customer-order-head');
    const idWrap = createElement('div');
    idWrap.append(createElement('small', '', 'ВАШ ЗАКАЗ'), createElement('h3', '', order.id));
    const statusClass = order.status === 'В работе' ? 'status-work' : (order.status === 'Не принят' ? 'status-rejected' : '');
    const status = createElement('span', `status-pill ${statusClass}`, order.status);
    head.append(idWrap, status);
    card.append(head);
    card.append(createElement('p', 'customer-order-description', order.description));

    const meta = createElement('div', 'customer-order-meta');
    const budget = createElement('div');
    budget.append(createElement('span', '', 'БЮДЖЕТ'), createElement('strong', '', order.budget));
    const date = createElement('div');
    date.append(createElement('span', '', 'СОЗДАН'), createElement('strong', '', formatDate(order.created_at)));
    meta.append(budget, date);
    card.append(meta);

    const actions = createElement('div', 'customer-order-actions');
    const refresh = createElement('button', 'button button-outline', '↻ Обновить статус');
    refresh.type = 'button';
    refresh.addEventListener('click', () => loadCustomerOrder(token, { fromButton: refresh }));
    const copy = createElement('button', 'button button-dark', 'Копировать личную ссылку ↗');
    copy.type = 'button';
    copy.addEventListener('click', () => copyText(secureOrderUrl(token)));
    actions.append(refresh, copy);
    card.append(actions);
    card.append(createElement('p', 'private-access-reminder', 'Сохраните персональную ссылку. Не отправляйте её посторонним: она является ключом доступа к вашему заказу. Статус можно обновить в любой момент.'));
    container.append(card);
  }

  async function loadCustomerOrder(token, options = {}) {
    const feedback = $('#lookupFeedback');
    const button = options.fromButton || $('#lookupButton');
    if (button) button.disabled = true;
    if (!options.silent) setFeedback(feedback, 'Загружаем ваш заказ…');
    try {
      const result = await api('/api/my-order', { method: 'POST', body: JSON.stringify({ token }) });
      activeToken = token;
      safeStorageSet(ACCESS_KEY, token);
      renderCustomerOrder(result.order, token);
      setFeedback(feedback, '');
    } catch (error) {
      if (!options.silent) setFeedback(feedback, error.message, 'error');
      if (options.silent) {
        $('#customerOrderCard').hidden = true;
        $('#orderLookupBlock').hidden = false;
        setFeedback(feedback, 'Не удалось открыть сохранённый заказ. Вставьте действующую ссылку или код доступа.', 'error');
      }
    } finally {
      if (button) button.disabled = false;
    }
  }

  function initOrderLookup() {
    $('#lookupForm')?.addEventListener('submit', async event => {
      event.preventDefault();
      const token = normalizeToken($('#accessToken').value);
      if (!token) {
        setFeedback($('#lookupFeedback'), 'Введите секретный код доступа.', 'error');
        return;
      }
      await loadCustomerOrder(token);
    });
  }

  function openWorkModal(key) {
    const item = examples[key];
    if (!item) return;
    $('#modalNumber').textContent = item.number;
    const content = $('#modalContent');
    content.innerHTML = `
      <div class="modal-project-heading"><div><div class="work-category">${item.category}</div><h2 id="modalTitle">${item.title}</h2></div><p>${item.description}</p></div>
      <div class="modal-preview">${item.preview}</div>
      <div class="modal-facts"><div class="modal-fact"><span>ОСНОВНАЯ ЗАДАЧА</span><strong>${item.goals}</strong></div><div class="modal-fact"><span>ВИЗУАЛЬНОЕ НАПРАВЛЕНИЕ</span><strong>${item.style}</strong></div><div class="modal-fact"><span>СТРУКТУРА</span><strong>${item.blocks}</strong></div></div>
      <div class="modal-footer"><p>Демонстрационный концепт · Интерфейс показан внутри этого окна.</p><button class="button button-dark" type="button" data-modal-order>Хочу похожий сайт ↗</button></div>`;
    $('#workModal').showModal();
    $('[data-modal-order]', content).addEventListener('click', () => {
      $('#workModal').close();
      setPage('home');
      window.setTimeout(() => $('#orderFormSection')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    });
  }

  function initWorkModal() {
    $$('[data-work]').forEach(button => button.addEventListener('click', () => openWorkModal(button.dataset.work)));
    $('#closeWorkModal')?.addEventListener('click', () => $('#workModal').close());
    $('#workModal')?.addEventListener('click', event => {
      if (event.target === $('#workModal')) $('#workModal').close();
    });
    $('#workModal')?.addEventListener('cancel', () => $('#workModal').close());
  }

  initNavigation();
  initOrderForm();
  initOrderLookup();
  initWorkModal();
})();
