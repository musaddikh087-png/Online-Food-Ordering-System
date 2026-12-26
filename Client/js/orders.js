
const ORDERS_API_URL = window.FOODIE_API_CONFIG.endpoints.orders;
const ordersContent = document.querySelector('#orders-content');

function formatPrice(value) {
  const price = Number(value);
  return `৳ ${Number.isFinite(price) ? price.toLocaleString() : '0'}`;
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Date unavailable'
    : new Intl.DateTimeFormat(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(date);
}

function createState({
  icon,
  title,
  message,
  error = false,
  showMenuLink = false,
}) {
  const state = document.createElement('div');
  state.className = `orders-state${error ? ' orders-state-error' : ''}`;

  const iconElement = document.createElement('span');
  iconElement.className = 'state-icon';
  iconElement.setAttribute('aria-hidden', 'true');
  iconElement.textContent = icon;

  const heading = document.createElement('h2');
  heading.textContent = title;

  const text = document.createElement('p');
  text.textContent = message;

  state.append(iconElement, heading, text);

  if (showMenuLink) {
    const link = document.createElement('a');
    link.className = 'button button-primary';
    link.href = '../index.html#menu';
    link.innerHTML = 'Browse the Menu <span aria-hidden="true">→</span>';
    state.append(link);
  }

  return state;
}

function createOrderCard(order) {
  const card = document.createElement('article');
  card.className = 'order-card';
  card.dataset.orderId = order._id || order.id || '';

  const header = document.createElement('div');
  header.className = 'order-header';

  const details = document.createElement('div');

  const label = document.createElement('span');
  label.className = 'order-label';
  label.textContent = 'Order ID';

  const id = document.createElement('strong');
  id.className = 'order-id';
  id.textContent = order._id || order.id || 'Unavailable';

  const date = document.createElement('p');
  date.className = 'order-date';
  date.textContent = formatDate(order.createdAt);

  details.append(label, id, date);

  // Delivery and payment statuses
  const statuses = document.createElement('div');
  statuses.className = 'order-statuses';

  const delivery = document.createElement('div');
  delivery.className = 'status-group';

  const deliveryLabel = document.createElement('span');
  deliveryLabel.className = 'status-label';
  deliveryLabel.textContent = 'Delivery';

  const deliveryStatus = document.createElement('span');
  deliveryStatus.className = 'status';
  deliveryStatus.dataset.orderStatus = '';
  deliveryStatus.textContent = order.status || 'Pending';

  delivery.append(deliveryLabel, deliveryStatus);

  const payment = document.createElement('div');
  payment.className = 'status-group';

  const paymentLabel = document.createElement('span');
  paymentLabel.className = 'status-label';
  paymentLabel.textContent = 'Payment';

  const paymentStatus = document.createElement('span');
  const paymentValue = String(order.paymentStatus || 'Pending').toLowerCase();

  paymentStatus.className =
    `status payment-status payment-${paymentValue}`;
  paymentStatus.textContent = order.paymentStatus || 'Pending';

  payment.append(paymentLabel, paymentStatus);

  statuses.append(delivery, payment);
  header.append(details, statuses);

  // Order items
  const body = document.createElement('div');
  body.className = 'order-body';

  const headings = document.createElement('div');
  headings.className = 'items-heading';

  ['Items', 'Price', 'Quantity', 'Subtotal'].forEach((text) => {
    const heading = document.createElement('span');
    heading.textContent = text;
    headings.append(heading);
  });

  body.append(headings);

  const items = Array.isArray(order.items) ? order.items : [];

  items.forEach((item) => {
    const row = document.createElement('div');
    row.className = 'order-item';

    const values = [
      item.name || 'Item unavailable',
      formatPrice(item.price),
      item.quantity ?? 0,
      formatPrice(
        item.subtotal ??
        Number(item.price) * Number(item.quantity)
      ),
    ];

    values.forEach((value) => {
      const cell = document.createElement('span');
      cell.textContent = value;
      row.append(cell);
    });

    body.append(row);
  });

  // Order total
  const total = document.createElement('div');
  total.className = 'order-total';

  const totalLabel = document.createElement('span');
  totalLabel.textContent = 'Order Total';

  const totalValue = document.createElement('strong');
  totalValue.textContent = formatPrice(order.total);

  total.append(totalLabel, totalValue);

  card.append(header, body, total);

  // Transaction ID
  if (order.transactionId) {
    const transaction = document.createElement('p');
    transaction.className = 'transaction-id';

    const transactionLabel = document.createElement('span');
    transactionLabel.textContent = 'Transaction ID';

    const transactionValue = document.createElement('strong');
    transactionValue.textContent = order.transactionId;

    transaction.append(transactionLabel, transactionValue);
    card.append(transaction);
  }

  return card;
}

async function loadOrders() {
  ordersContent.replaceChildren();
  ordersContent.setAttribute('aria-busy', 'true');

  const loading = document.createElement('div');
  loading.className = 'loading-state';

  loading.innerHTML =
    '<span class="loading-spinner" aria-hidden="true"></span><span>Loading your orders…</span>';

  ordersContent.append(loading);

  try {
    const token = localStorage.getItem('foodieToken');

    const response = await fetch(ORDERS_API_URL, {
      headers: token
        ? { Authorization: `Bearer ${token}` }
        : {},
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
      if (response.status === 401) {
        throw new Error('authentication');
      }

      throw new Error(
        data.message || 'We could not load your orders. Please try again.'
      );
    }

    const orders = Array.isArray(data.orders) ? data.orders : [];

    ordersContent.replaceChildren();

    if (!orders.length) {
      ordersContent.append(
        createState({
          icon: '🍽️',
          title: 'No orders yet',
          message:
            'Your order history will appear here after you place an order.',
          showMenuLink: true,
        })
      );
      return;
    }

    const list = document.createElement('div');
    list.className = 'orders-list';

    orders.forEach((order) => {
      list.append(createOrderCard(order));
    });

    ordersContent.append(list);
  } catch (error) {
    ordersContent.replaceChildren();

    const isAuthenticationError =
      error.message === 'authentication';

    ordersContent.append(
      createState({
        icon: isAuthenticationError ? '🔒' : '⚠️',
        title: isAuthenticationError
          ? 'Orders need authentication'
          : 'Unable to load orders',
        message: isAuthenticationError
          ? 'Please log in to view your order history.'
          : error.message ||
            'Unable to reach the ordering service. Please try again.',
        error: true,
        showMenuLink: !isAuthenticationError,
      })
    );
  } finally {
    ordersContent.setAttribute('aria-busy', 'false');
  }
}

// Update delivery status through Socket.IO
function applyOrderStatusUpdate(update) {
  if (!update?.orderId || typeof update.status !== 'string') {
    return;
  }

  for (const card of ordersContent.querySelectorAll(
    '.order-card[data-order-id]'
  )) {
    if (card.dataset.orderId !== update.orderId) {
      continue;
    }

    const status = card.querySelector('[data-order-status]');

    if (status) {
      status.textContent = update.status;
    }

    return;
  }
}

// Connect to real-time order updates
function connectOrderUpdates(token) {
  const apiOrigin = new URL(
    ORDERS_API_URL,
    window.location.href
  ).origin;

  const socketScript = document.createElement('script');

  socketScript.src = `${apiOrigin}/socket.io/socket.io.js`;
  socketScript.async = true;

  socketScript.onload = () => {
    if (typeof window.io !== 'function') {
      return;
    }

    const socket = window.io(apiOrigin, {
      auth: { token },
    });

    socket.on('order:status-updated', applyOrderStatusUpdate);

    // Reload orders after initial connection and reconnection
    socket.on('connect', () => loadOrders());
  };

  document.head.append(socketScript);
}

// Initialize page
document.querySelector('#year').textContent =
  new Date().getFullYear();

const authToken = localStorage.getItem('foodieToken');

loadOrders().then(() => {
  if (authToken) {
    connectOrderUpdates(authToken);
  }
});

