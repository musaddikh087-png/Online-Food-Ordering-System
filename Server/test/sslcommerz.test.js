import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isValidSslcommerzValidation, markOrderPaid, verifySslcommerzTransaction } from '../services/sslcommerz.js';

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
  const order = { _id: 'order-1', transactionId: 'FDABC123', total: 320, paymentStatus: 'Pending' };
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
  assert.equal(updateCount, 1);
});
