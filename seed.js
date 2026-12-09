require('dotenv').config();

const { connectDatabase, User, DashboardDetail, defaultUsers, defaultDashboard } = require('./db');

async function seedData() {
  const connected = await connectDatabase();

  if (!connected) {
    console.log('Seed skipped because MongoDB is unavailable.');
    return;
  }

  await User.deleteMany({});
  await User.insertMany(defaultUsers);

  await DashboardDetail.deleteMany({});
  await DashboardDetail.create({
    ...defaultDashboard,
    lastUpdated: new Date(),
  });

  console.log('Seed data inserted into MongoDB.');
  process.exit(0);
}

seedData().catch((error) => {
  console.error('Failed to seed mongo data:', error);
  process.exit(1);
});
