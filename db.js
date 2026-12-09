const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    phone: { type: String, default: '' },
    passwordHash: { type: String, select: false },
    role: { type: String, enum: ['User', 'Partner', 'Owner'], default: 'User' },
    status: { type: String, enum: ['Active', 'Pending', 'Disabled'], default: 'Active' },
  },
  { timestamps: true }
);

const dashboardSchema = new mongoose.Schema(
  {
    activeAircraft: { type: Number, required: true },
    maintenanceAlerts: { type: Number, required: true },
    onTimeRate: { type: Number, required: true },
    systemStatus: { type: String, default: 'Operational' },
    inspectionWindow: { type: String, default: 'Due in 4 days' },
    lastUpdated: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

const appointmentSchema = new mongoose.Schema(
  {
    trackingCode: { type: String, required: true, unique: true },
    customerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    assignedPartnerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    name: { type: String, required: true },
    email: { type: String, required: true },
    phone: { type: String, required: true },
    aircraft: { type: String, required: true },
    serviceType: { type: String, required: true },
    preferredDate: { type: Date, required: true },
    notes: { type: String, default: '' },
    status: { type: String, default: 'Request received' },
    mechanicName: { type: String, default: '' },
  },
  { timestamps: true }
);

const User = mongoose.models.User || mongoose.model('User', userSchema);
const DashboardDetail =
  mongoose.models.DashboardDetail ||
  mongoose.model('DashboardDetail', dashboardSchema);
const Appointment =
  mongoose.models.Appointment || mongoose.model('Appointment', appointmentSchema);

const defaultUsers = [
  {
    name: 'John Doe',
    email: 'john@example.com',
    phone: '+1 555 123 4567',
    role: 'User',
    status: 'Active',
  },
  {
    name: 'Jane Smith',
    email: 'jane@example.com',
    phone: '+1 555 765 4321',
    role: 'User',
    status: 'Active',
  },
  {
    name: 'Michael Lee',
    email: 'michael@example.com',
    phone: '+1 555 478 9012',
    role: 'Partner',
    status: 'Active',
  },
];

const defaultDashboard = {
  activeAircraft: 128,
  maintenanceAlerts: 8,
  onTimeRate: 96.4,
  systemStatus: 'Operational',
  inspectionWindow: 'Due in 4 days',
  lastUpdated: new Date(),
};

async function connectDatabase() {
  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/air-mechanic';

  try {
    await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 5000,
    });
    console.log('Connected to MongoDB successfully.');
    return true;
  } catch (error) {
    console.warn(
      `MongoDB connection unavailable (${error.message}). The app will use temporary in-memory data.`
    );
    return false;
  }
}

module.exports = {
  connectDatabase,
  User,
  DashboardDetail,
  Appointment,
  defaultUsers,
  defaultDashboard,
};
