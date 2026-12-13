const mongoose = require("mongoose");
const { Schema } = mongoose;

const userModel = new Schema({
	userID: {
		type: String,
		unique: true
	},
	name: String,
	gender: Number,
	vanity: String,
	exp: {
		type: Number,
		default: 0
	},
	money: {
		type: Number,
		default: 0
	},
	banned: {
		type: Object,
		default: {}
	},
	settings: {
		type: Object,
		default: {}
	},
	data: {
		type: Object,
		default: {}
	}
}, {
	timestamps: true,
	minimize: false,
	// Commands add their own top-level keys (inventory, game state, etc.).
	// Without this Mongoose silently drops them from $set on every save, which
	// made slot/dice quota and other progress appear stuck.
	strict: false
});

module.exports = mongoose.model("users", userModel);