import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import express from 'express';
import Order from '../models/Order.js';
import paymentRoutes from '../routes/paymentRoutes.js';
import { isValidSslcommerzValidation, isVerifiedUnsuccessfulTransaction, markOrderPaid, verifySslcommerzTransaction } from '../services/sslcommerz.js';

const config = {
  storeId: 'sandbox-store',
  storePassword: 'sandbox-password',
  validationUrl: 'https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php',
};

const validPayment = {
  status: 'VALID',
  tran_id: 'FDABC123',
  amount: '320.00',
  currency: 'BDT',
  risk_level: '0',
};

const pendingOrder = {
  _id: 'order-1',
  transactionId: 'FDABC123',
  total: 320,
  paymentStatus: 'Pending',
  status: 'Pending',
};
const originalOrderMethods = {
  findOne: Order.findOne,
  findOneAndUpdate: Order.findOneAndUpdate,
};
const originalFetch = globalThis.fetch;
const originalEnv = {
  SSLCOMMERZ_STORE_ID: process.env.SSLCOMMERZ_STORE_ID,
  SSLCOMMERZ_STORE_PASSWORD: process.env.SSLCOMMERZ_STORE_PASSWORD,
  SSLCOMMERZ_IS_SANDBOX: process.env.SSLCOMMERZ_IS_SANDBOX,
};
let transactionLookup;
let lookupCount;
let server;
let baseUrl;

before(async () => {
  process.env.SSLCOMMERZ_STORE_ID = 'sandbox-store';
  process.env.SSLCOMMERZ_STORE_PASSWORD = 'sandbox-password';
  process.env.SSLCOMMERZ_IS_SANDBOX = 'true';
  Order.findOne = async ({ transactionId, paymentStatus }) => (
    pendingOrder.transactionId === transactionId
    && pendingOrder.paymentStatus === paymentStatus
      ? pendingOrder
      : null
  );
  Order.findOneAndUpdate = async (filter, update) => {
    if (
      filter._id !== pendingOrder._id
      || filter.transactionId !== pendingOrder.transactionId
      || filter.paymentStatus !== pendingOrder.paymentStatus
    ) return null;
    Object.assign(pendingOrder, update.$set);
    return pendingOrder;
  };
  globalThis.fetch = async (url) => {
    lookupCount += 1;
    transactionLookup.url = new URL(url);
    return { ok: true, json: async () => transactionLookup.data };
  };

  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.use('/api/payments', paymentRoutes);
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api/payments`;
});

after(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  Order.findOne = originalOrderMethods.findOne;
  Order.findOneAndUpdate = originalOrderMethods.findOneAndUpdate;
  globalThis.fetch = originalFetch;
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function resetPaymentFixture(data) {
  pendingOrder.paymentStatus = 'Pending';
  transactionLookup = { data, url: null };
  lookupCount = 0;
}

function verifiedTransaction(status, overrides = {}) {
  return {
    APIConnect: 'DONE',
    element: [{ tran_id: 'FDABC123', amount: '320.00', currency_type: 'BDT', status, ...overrides }],
  };
}

async function callback(path, body) {
  return originalFetch(`${baseUrl}/${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('validates transaction ID, amount, currency, and successful payment status', async () => {
  let requestedUrl;
  const verified = await verifySslcommerzTransaction({
    valId: 'validation-id',
    expectedTransactionId: 'FDABC123',
    expectedAmount: 320,
    config,
    fetchImpl: async (url) => {
      requestedUrl = new URL(url);
      return { ok: true, json: async () => validPayment };
    },
  });

  assert.equal(verified, true);
  assert.equal(requestedUrl.searchParams.get('val_id'), 'validation-id');
  assert.equal(requestedUrl.searchParams.get('store_id'), config.storeId);
  assert.equal(requestedUrl.searchParams.get('store_passwd'), config.storePassword);
  assert.equal(isValidSslcommerzValidation({ ...validPayment, amount: '319.99' }, 'FDABC123', 320), false);
  assert.equal(isValidSslcommerzValidation({ ...validPayment, tran_id: 'other' }, 'FDABC123', 320), false);
  assert.equal(isValidSslcommerzValidation({ ...validPayment, status: 'FAILED' }, 'FDABC123', 320), false);
  assert.equal(isValidSslcommerzValidation({ ...validPayment, risk_level: '1' }, 'FDABC123', 320), false);
});

test('duplicate verified callbacks leave the order Paid exactly once', async () => {
  const order = { _id: 'order-1', transactionId: 'FDABC123', total: 320, paymentStatus: 'Pending', status: 'Pending' };
  let updateCount = 0;
  const OrderModel = {
    async updateOne(filter, update) {
      assert.deepEqual(filter, { _id: 'order-1', transactionId: 'FDABC123', paymentStatus: 'Pending' });
      if (order.paymentStatus !== 'Pending') return { modifiedCount: 0 };
      updateCount += 1;
      order.paymentStatus = update.$set.paymentStatus;
      return { modifiedCount: 1 };
    },
    findById() {
      return { select: async () => ({ paymentStatus: order.paymentStatus }) };
    },
  };

  assert.equal(await markOrderPaid(OrderModel, order, validPayment), true);
  assert.equal(await markOrderPaid(OrderModel, order, validPayment), true);
  assert.equal(order.paymentStatus, 'Paid');
  assert.equal(order.status, 'Pending');
  assert.equal(updateCount, 1);
});

test('fail and cancel callbacks cannot change status from callback data alone', async () => {
  resetPaymentFixture({
    APIConnect: 'FAILED',
    element: [{ tran_id: 'FDABC123', amount: '320.00', currency_type: 'BDT', status: 'FAILED' }],
  });
  const forgedFailure = await callback('fail', { tran_id: 'FDABC123', status: 'FAILED' });
  assert.equal(forgedFailure.status, 303);
  assert.equal(pendingOrder.paymentStatus, 'Pending');

  resetPaymentFixture(verifiedTransaction('FAILED', { tran_id: 'OTHER-TRANSACTION' }));
  const forgedCancel = await callback('cancel', { tran_id: 'FDABC123', status: 'CANCELLED' });
  assert.equal(forgedCancel.status, 303);
  assert.equal(pendingOrder.paymentStatus, 'Pending');
  assert.equal(transactionLookup.url.searchParams.get('tran_id'), 'FDABC123');
  assert.equal(transactionLookup.url.searchParams.get('store_id'), 'sandbox-store');
});

test('unknown transaction IDs never update an order or trigger a lookup', async () => {
  resetPaymentFixture(verifiedTransaction('FAILED'));
  const response = await callback('fail', { tran_id: 'UNKNOWN-TRANSACTION', status: 'FAILED' });

  assert.equal(response.status, 303);
  assert.equal(pendingOrder.paymentStatus, 'Pending');
  assert.equal(lookupCount, 0);
});

test('fail and cancel status changes require matching server-verified transaction, amount, currency, and status', async () => {
  resetPaymentFixture(verifiedTransaction('FAILED'));
  const failed = await callback('fail', { tran_id: 'FDABC123', status: 'FAILED' });
  assert.equal(failed.status, 303);
  assert.equal(pendingOrder.paymentStatus, 'Failed');

  resetPaymentFixture(verifiedTransaction('CANCELLED'));
  const cancelled = await callback('cancel', { tran_id: 'FDABC123', status: 'CANCELLED' });
  assert.equal(cancelled.status, 303);
  assert.equal(pendingOrder.paymentStatus, 'Cancelled');
  assert.equal(lookupCount, 1);
});

test('failed and cancelled IPNs use the same server-side verification', async () => {
  resetPaymentFixture(verifiedTransaction('CANCELLED'));
  const response = await callback('ipn', { tran_id: 'FDABC123', status: 'CANCELLED' });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'OK');
  assert.equal(pendingOrder.paymentStatus, 'Cancelled');
  assert.equal(lookupCount, 1);
});

test('verified unsuccessful transaction validation rejects wrong amounts and statuses', () => {
  assert.equal(isVerifiedUnsuccessfulTransaction(verifiedTransaction('FAILED'), 'FDABC123', 320, 'FAILED'), true);
  assert.equal(isVerifiedUnsuccessfulTransaction(verifiedTransaction('FAILED', { amount: '319.99' }), 'FDABC123', 320, 'FAILED'), false);
  assert.equal(isVerifiedUnsuccessfulTransaction(verifiedTransaction('CANCELLED'), 'FDABC123', 320, 'FAILED'), false);
  assert.equal(isVerifiedUnsuccessfulTransaction({ APIConnect: 'FAILED', element: [] }, 'FDABC123', 320, 'FAILED'), false);
});
