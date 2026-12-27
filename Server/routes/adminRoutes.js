import express from 'express';
import mongoose from 'mongoose';
import authenticate, { requireAdmin } from '../middleware/authMiddleware.js';
import Food from '../models/Food.js';
import Order from '../models/Order.js';
import { adminWriteRateLimit } from '../middleware/rateLimits.js';
import { writeAuditEvent } from '../services/audit.js';
import { emitOrderStatusUpdated } from '../realtime/socketServer.js';

const router = express.Router();
const statuses = ['Pending', 'Confirmed', 'Preparing', 'Out for Delivery', 'Delivered', 'Cancelled'];
router.use(authenticate, requireAdmin);

function validateFood(body) {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const description = typeof body.description === 'string' ? body.description.trim() : '';
  const category = typeof body.category === 'string' ? body.category.trim() : '';
  const image = typeof body.image === 'string' ? body.image.trim() : '';
  const price = Number(body.price);
  if (!name || !description || !category || !image || !Number.isFinite(price) || price < 0 || typeof body.available !== 'boolean') return null;
  try { const url = new URL(image); if (!['http:', 'https:'].includes(url.protocol)) return null; } catch { return null; }
  return { name, description, category, image, price, available: body.available };
}

function auditAdminAction(req, action, outcome, targetId = null) {
  return writeAuditEvent(req, { action, outcome, actorId: req.user?.id, targetId });
}

router.get('/foods', async (req, res) => {
  try { return res.json({ foods: await Food.find().sort({ createdAt: -1 }) }); }
  catch { return res.status(500).json({ message: 'Unable to retrieve food items.' }); }
});

router.post('/foods', adminWriteRateLimit, async (req, res) => {
  const food = validateFood(req.body);
  if (!food) {
    await auditAdminAction(req, 'admin.food.create', 'failure');
    return res.status(400).json({ message: 'Enter a name, description, non-negative price, category, valid image URL, and availability.' });
  }
  try {
    const created = await Food.create(food);
    await auditAdminAction(req, 'admin.food.create', 'success', String(created._id));
    return res.status(201).json({ food: created });
  } catch {
    await auditAdminAction(req, 'admin.food.create', 'failure');
    return res.status(500).json({ message: 'Unable to create food item.' });
  }
});

router.put('/foods/:id', adminWriteRateLimit, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    await auditAdminAction(req, 'admin.food.update', 'failure');
    return res.status(400).json({ message: 'Invalid food item ID.' });
  }
  const food = validateFood(req.body);
  if (!food) {
    await auditAdminAction(req, 'admin.food.update', 'failure', req.params.id);
    return res.status(400).json({ message: 'Enter a name, description, non-negative price, category, valid image URL, and availability.' });
  }
  try {
    const updated = await Food.findByIdAndUpdate(req.params.id, food, { new: true, runValidators: true });
    await auditAdminAction(req, 'admin.food.update', updated ? 'success' : 'failure', req.params.id);
    return updated ? res.json({ food: updated }) : res.status(404).json({ message: 'Food item not found.' });
  } catch {
    await auditAdminAction(req, 'admin.food.update', 'failure', req.params.id);
    return res.status(500).json({ message: 'Unable to update food item.' });
  }
});

router.delete('/foods/:id', adminWriteRateLimit, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    await auditAdminAction(req, 'admin.food.delete', 'failure');
    return res.status(400).json({ message: 'Invalid food item ID.' });
  }
  try {
    const deleted = await Food.findByIdAndDelete(req.params.id);
    await auditAdminAction(req, 'admin.food.delete', deleted ? 'success' : 'failure', req.params.id);
    return deleted ? res.json({ message: 'Food item deleted.' }) : res.status(404).json({ message: 'Food item not found.' });
  } catch {
    await auditAdminAction(req, 'admin.food.delete', 'failure', req.params.id);
    return res.status(500).json({ message: 'Unable to delete food item.' });
  }
});

router.get('/orders', async (req, res) => {
  try { return res.json({ orders: await Order.find().sort({ createdAt: -1 }).lean() }); }
  catch { return res.status(500).json({ message: 'Unable to retrieve orders.' }); }
});

router.patch('/orders/:id/status', adminWriteRateLimit, async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    await auditAdminAction(req, 'admin.order.status.update', 'failure');
    return res.status(400).json({ message: 'Invalid order ID.' });
  }
  const { status } = req.body;
  if (!statuses.includes(status)) {
    await auditAdminAction(req, 'admin.order.status.update', 'failure', req.params.id);
    return res.status(400).json({ message: 'Invalid order status.' });
  }
  try {
    const order = await Order.findByIdAndUpdate(req.params.id, { status }, { new: true, runValidators: true });
    await auditAdminAction(req, 'admin.order.status.update', order ? 'success' : 'failure', req.params.id);
    if (!order) return res.status(404).json({ message: 'Order not found.' });
    emitOrderStatusUpdated(order);
    return res.json({ order });
  } catch {
    await auditAdminAction(req, 'admin.order.status.update', 'failure', req.params.id);
    return res.status(500).json({ message: 'Unable to update order status.' });
  }
});

export default router;
