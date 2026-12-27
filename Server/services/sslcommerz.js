const SANDBOX_BASE_URL = 'https://sandbox.sslcommerz.com';
const LIVE_BASE_URL = 'https://securepay.sslcommerz.com';

export function getSslcommerzConfig(env = process.env) {
  const storeId = env.SSLCOMMERZ_STORE_ID;
  const storePassword = env.SSLCOMMERZ_STORE_PASSWORD;
  if (!storeId || !storePassword) throw new Error('SSLCOMMERZ credentials are not configured.');
  const sandbox = env.SSLCOMMERZ_IS_SANDBOX !== 'false';
  return {
    storeId,
    storePassword,
    sessionUrl: `${sandbox ? SANDBOX_BASE_URL : LIVE_BASE_URL}/gwprocess/v4/api.php`,
    validationUrl: `${sandbox ? SANDBOX_BASE_URL : LIVE_BASE_URL}/validator/api/validationserverAPI.php`,
  };
}

export async function createSslcommerzSession({ fields, config = getSslcommerzConfig(), fetchImpl = fetch }) {
  const response = await fetchImpl(config.sessionUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      store_id: config.storeId,
      store_passwd: config.storePassword,
      ...fields,
    }),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error('SSLCOMMERZ session request failed.');
  const data = await response.json();
  const gatewayUrl = typeof data.GatewayPageURL === 'string' ? new URL(data.GatewayPageURL) : null;
  const allowedHosts = ['sandbox.sslcommerz.com', 'securepay.sslcommerz.com'];
  if (!gatewayUrl || gatewayUrl.protocol !== 'https:' || !allowedHosts.includes(gatewayUrl.hostname)) {
    throw new Error('SSLCOMMERZ did not return a valid hosted payment URL.');
  }
  return data;
}

export async function fetchSslcommerzValidation({ valId, config = getSslcommerzConfig(), fetchImpl = fetch }) {
  if (!valId) return null;
  const url = new URL(config.validationUrl);
  url.search = new URLSearchParams({
    val_id: valId,
    store_id: config.storeId,
    store_passwd: config.storePassword,
    format: 'json',
  });
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) return null;
  return response.json();
}

export async function fetchSslcommerzTransactionById({ transactionId, config = getSslcommerzConfig(), fetchImpl = fetch }) {
  if (!transactionId) return null;
  const url = new URL('/validator/api/merchantTransIDvalidationAPI.php', config.validationUrl);
  url.search = new URLSearchParams({
    tran_id: transactionId,
    store_id: config.storeId,
    store_passwd: config.storePassword,
    format: 'json',
  });
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
  if (!response.ok) return null;
  return response.json();
}

export function isVerifiedUnsuccessfulTransaction(data, expectedTransactionId, expectedAmount, expectedStatus) {
  if (!data || data.APIConnect !== 'DONE' || !expectedTransactionId || !Number.isFinite(Number(expectedAmount))) return false;
  if (!['FAILED', 'CANCELLED'].includes(expectedStatus)) return false;

  const records = Array.isArray(data.element) ? data.element : [];
  const transaction = records.find((record) => String(record?.tran_id || '') === String(expectedTransactionId));
  const amountMatches = transaction && Number.isFinite(Number(transaction.amount))
    && Math.round(Number(transaction.amount) * 100) === Math.round(Number(expectedAmount) * 100);
  const currency = String(transaction?.currency ?? transaction?.currency_type ?? '').toUpperCase();

  return Boolean(transaction)
    && String(transaction.status || '').toUpperCase() === expectedStatus
    && amountMatches
    && currency === 'BDT';
}

export function isValidSslcommerzValidation(data, expectedTransactionId, expectedAmount) {
  if (!data || !expectedTransactionId || !Number.isFinite(Number(expectedAmount))) return false;
  const validStatus = ['VALID', 'VALIDATED'].includes(String(data.status || '').toUpperCase());
  const amountMatches = Number.isFinite(Number(data.amount))
    && Math.round(Number(data.amount) * 100) === Math.round(Number(expectedAmount) * 100);
  return validStatus
    && String(data.tran_id || '') === String(expectedTransactionId)
    && amountMatches
    && String(data.currency || '').toUpperCase() === 'BDT'
    && String(data.risk_level ?? '0') === '0';
}

export async function verifySslcommerzTransaction({ valId, expectedTransactionId, expectedAmount, config = getSslcommerzConfig(), fetchImpl = fetch }) {
  const validation = await fetchSslcommerzValidation({ valId, config, fetchImpl });
  return isValidSslcommerzValidation(validation, expectedTransactionId, expectedAmount);
}

export async function markOrderPaid(OrderModel, order, validation) {
  if (!order || !validation || order.paymentStatus === 'Paid') return order?.paymentStatus === 'Paid';
  const matches = String(validation.tran_id || '') === String(order.transactionId || '')
    && Number.isFinite(Number(validation.amount))
    && Math.round(Number(validation.amount) * 100) === Math.round(Number(order.total) * 100)
    && String(validation.currency || '').toUpperCase() === 'BDT'
    && String(validation.risk_level ?? '0') === '0'
    && ['VALID', 'VALIDATED'].includes(String(validation.status || '').toUpperCase());
  if (!matches) return false;

  const result = await OrderModel.updateOne(
    { _id: order._id, transactionId: order.transactionId, paymentStatus: 'Pending' },
    { $set: { paymentStatus: 'Paid' } }
  );
  if (result.modifiedCount === 1) return true;
  const current = await OrderModel.findById(order._id).select('paymentStatus');
  return current?.paymentStatus === 'Paid';
}
