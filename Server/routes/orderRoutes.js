import express from 'express';
import authenticate from '../middleware/authMiddleware.js';
import Order from '../models/Order.js';

const router = express.Router();

// POST /api/orders
router.post('/', authenticate, (req, res) => res.status(410).json({
  message: 'Order placement now requires the payment checkout at /api/payments/initiate.',
}));

// GET /api/orders
router.get('/', authenticate, async (req, res) => {
  try {
    if (!req.user?.id) {
      return res.status(401).json({ message: 'Authentication is required to view your orders.' });
    }

    const orders = await Order.find({ user: req.user.id }).sort({ createdAt: -1 });
    return res.json({ orders });
  } catch (error) {
    return res.status(500).json({ message: 'Unable to retrieve orders.' });
  }
});

export default router;
