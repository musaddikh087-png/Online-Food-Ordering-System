const resultElement = document.querySelector('#payment-result');
const resultStatus = new URLSearchParams(window.location.search).get('status');
const results = {
  success: { icon: '✅', title: 'Payment confirmed', message: 'Your payment was verified. Your order is now in your order history.' },
  failed: { icon: '⚠️', title: 'Payment not completed', message: 'The payment could not be completed. Your cart is still saved so you can try again.' },
  cancelled: { icon: '↩️', title: 'Payment cancelled', message: 'You cancelled the payment. Your cart is still saved.' },
};
const result = results[resultStatus] || results.failed;
if (resultStatus === 'success') localStorage.removeItem('foodieCart');
resultElement.replaceChildren();
const icon = document.createElement('span'); icon.className = 'state-icon'; icon.setAttribute('aria-hidden', 'true'); icon.textContent = result.icon;
const heading = document.createElement('h2'); heading.textContent = result.title;
const message = document.createElement('p'); message.textContent = result.message;
const link = document.createElement('a'); link.className = 'button button-primary'; link.href = resultStatus === 'success' ? 'orders.html' : 'checkout.html'; link.textContent = resultStatus === 'success' ? 'View my orders' : 'Return to checkout';
resultElement.append(icon, heading, message, link);
document.querySelector('#year').textContent = new Date().getFullYear();
