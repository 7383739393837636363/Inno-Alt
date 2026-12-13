module.exports = async function () {
	const { Sequelize } = require("sequelize");
	const fs = require("fs-extra");
	const path = require("path");

	// Sequelize's sqlite dialect reads "storage", not "host". Using the wrong
	// key silently falls back to an in-memory database, so every restart wiped
	// user money, task progress and game stats.
	const storage = path.join(__dirname, "..", "data", "data.sqlite");
	fs.ensureDirSync(path.dirname(storage));

	const sequelize = new Sequelize({
		dialect: "sqlite",
		storage,
		logging: false
	});

	const threadModel = require("../models/sqlite/thread.js")(sequelize);
	const userModel = require("../models/sqlite/user.js")(sequelize);
	const dashBoardModel = require("../models/sqlite/userDashBoard.js")(sequelize);
	const globalModel = require("../models/sqlite/global.js")(sequelize);

	await sequelize.sync({ force: false });

	return {
		threadModel,
		userModel,
		dashBoardModel,
		globalModel,
		sequelize
	};
};
