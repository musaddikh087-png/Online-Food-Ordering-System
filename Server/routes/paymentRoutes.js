import crypto from 'node:crypto';
import express from 'express';
import authenticate from '../middleware/authMiddleware.js';
import Food from '../models/Food.js';
import Order from '../models/Order.js';
import User from '../models/User.js';
import { createSslcommerzSession, fetchSslcommerzTransactionById, fetchSslcommerzValidation, getSslcommerzConfig, isValidSslcommerzValidation, isVerifiedUnsuccessfulTransaction, markOrderPaid } from '../services/sslcommerz.js';
import { paymentInitiationRateLimit } from '../middleware/rateLimits.js';

const router = express.Router();
const CLIENT_URL = process.env.CLIENT_URL || 'http://localhost:5500';
const SERVER_PUBLIC_URL = process.env.SERVER_PUBLIC_URL || 'http://localhost:5000';
const resultUrl = (status, orderId = '') => {
  const url = new URL('/pages/payment-result.html', CLIENT_URL);
  url.searchParams.set('status', status);
  if (orderId) url.searchParams.set('orderId', orderId);
  return url.toString();
};

router.post('/initiate', authenticate, paymentInitiationRateLimit, async (req, res) => {
  try {
    const { name, phone, address, items } = req.body;
    const customerName = typeof name === 'string' ? name.trim() : '';
    const customerPhone = typeof phone === 'string' ? phone.trim() : '';
    const deliveryAddress = typeof address === 'string' ? address.trim() : '';
    if (!customerName || !customerPhone || !deliveryAddress || !Array.isArray(items) || !items.length) {
      return res.status(400).json({ message: 'Name, phone, delivery address, and items are required.' });
    }
    if (items.length > 30 || items.some((item) => !item || typeof item.foodId !== 'string' || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 99)) {
      return res.status(400).json({ message: 'Each item must include a valid food ID and quantity.' });
    }

    const requested = new Map();
    for (const item of items) requested.set(item.foodId, (requested.get(item.foodId) || 0) + item.quantity);
    const foodIds = [...requested.keys()];
    const foods = await Food.find({ _id: { $in: foodIds }, available: true }).select('_id name price');
    if (foods.length !== foodIds.length) return res.status(400).json({ message: 'One or more items are unavailable. Refresh your cart and try again.' });

    const orderItems = foods.map((food) => {
      const quantity = requested.get(String(food._id));
      return { name: food.name, price: food.price, quantity, subtotal: food.price * quantity };
    });
    const total = orderItems.reduce((sum, item) => sum + item.subtotal, 0);
    if (!Number.isFinite(total) || total < 10 || total > 500000) return res.status(400).json({ message: 'SSLCOMMERZ payments must be between ৳10 and ৳500,000.' });

    const user = await User.findById(req.user.id).select('email');
    if (!user?.email || user.email.length > 50) return res.status(400).json({ message: 'Your account needs a valid email address of 50 characters or fewer to make a payment.' });
    const order = await Order.create({
      user: req.user.id,
      customerName,
      phone: customerPhone,
      deliveryAddress,
      items: orderItems,
      total,
      paymentStatus: 'Pending',
    });
    const transactionId = `FD${Date.now().toString(36)}${crypto.randomBytes(5).toString('hex')}`;
    order.transactionId = transactionId;
    await order.save();

    const config = getSslcommerzConfig();
    const session = await createSslcommerzSession({
      config,
      fields: {
        total_amount: total.toFixed(2),
        currency: 'BDT',
        tran_id: transactionId,
        success_url: new URL('/api/payments/success', SERVER_PUBLIC_URL).toString(),
        fail_url: new URL('/api/payments/fail', SERVER_PUBLIC_URL).toString(),
        cancel_url: new URL('/api/payments/cancel', SERVER_PUBLIC_URL).toString(),
        ipn_url: new URL('/api/payments/ipn', SERVER_PUBLIC_URL).toString(),
        shipping_method: 'NO',
        product_name: orderItems.map((item) => item.name).join(', ').slice(0, 200),
        product_category: 'Food',
        product_profile: 'general',
        cus_name: customerName.slice(0, 50),
        cus_email: user.email,
        cus_add1: deliveryAddress.slice(0, 50),
        cus_city: 'Dhaka',
        cus_country: 'Bangladesh',
        cus_phone: customerPhone.slice(0, 20),
      },
    });
    return res.status(201).json({ gatewayUrl: session.GatewayPageURL, orderId: order._id });
  } catch (error) {
    const missingCredentials = error.message === 'SSLCOMMERZ credentials are not configured.';
    return res.status(missingCredentials ? 503 : 502).json({ message: missingCredentials ? error.message : 'Unable to start the payment session. Please try again.' });
  }
});

async function processSuccessfulCallback(payload) {
  const transactionId = typeof payload.tran_id === 'string' ? payload.tran_id : '';
  if (!transactionId || typeof payload.val_id !== 'string' || !payload.val_id) return null;
  const order = await Order.findOne({ transactionId });
  if (!order) return null;
  const config = getSslcommerzConfig();
  const validation = await fetchSslcommerzValidation({ valId: payload.val_id, config });
  if (!isValidSslcommerzValidation(validation, order.transactionId, order.total)) return null;
  if (!await markOrderPaid(Order, order, validation)) return null;
  return order;
}

router.post('/success', async (req, res) => {
  try {
    const order = await processSuccessfulCallback(req.body);
    return res.redirect(303, resultUrl(order ? 'success' : 'failed', order?._id));
  } catch {
    return res.redirect(303, resultUrl('failed'));
  }
});

async function recordUnsuccessfulPayment(payload, paymentStatus) {
  const transactionId = typeof payload?.tran_id === 'string' ? payload.tran_id : '';
  if (!transactionId) return null;

  const order = await Order.findOne({ transactionId, paymentStatus: 'Pending' });
  if (!order) return null;

  const config = getSslcommerzConfig();
  const verified = await fetchSslcommerzTransactionById({ transactionId, config });
  const expectedStatus = paymentStatus.toUpperCase();
  if (!isVerifiedUnsuccessfulTransaction(verified, order.transactionId, order.total, expectedStatus)) return null;

  return Order.findOneAndUpdate(
    { _id: order._id, transactionId: order.transactionId, paymentStatus: 'Pending' },
    { $set: { paymentStatus } },
    { new: true }
  );
}

router.post('/fail', async (req, res) => {
  try { const order = await recordUnsuccessfulPayment(req.body, 'Failed'); return res.redirect(303, resultUrl('failed', order?._id)); }
  catch { return res.redirect(303, resultUrl('failed')); }
});

router.post('/cancel', async (req, res) => {
  try { const order = await recordUnsuccessfulPayment(req.body, 'Cancelled'); return res.redirect(303, resultUrl('cancelled', order?._id)); }
  catch { return res.redirect(303, resultUrl('cancelled')); }
});

router.post('/ipn', async (req, res) => {
  try {
    if (String(req.body?.status || '').toUpperCase() === 'VALID') await processSuccessfulCallback(req.body);
    else if (String(req.body?.status || '').toUpperCase() === 'FAILED') await recordUnsuccessfulPayment(req.body, 'Failed');
    else if (String(req.body?.status || '').toUpperCase() === 'CANCELLED') await recordUnsuccessfulPayment(req.body, 'Cancelled');
    return res.status(200).send('OK');
  } catch {
    return res.status(500).send('Unable to process payment notification.');
  }
});

export default router;
