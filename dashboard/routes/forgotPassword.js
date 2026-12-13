const bcrypt = require("bcryptjs");
const expres = require("express");
const router = expres.Router();

module.exports = function ({ unAuthenticated, validateEmail, randomNumberApikey, transporter, generateEmailVerificationCode, expireVerifyCode, dashBoardData }) {
	router
		.get("/", unAuthenticated, (req, res) => {
			res.render("forgot-password");
		})
		.get("/submit-code", unAuthenticated, (req, res) => {
			if (!req.session.resetPassword)
				return res.redirect("/forgot-password");
			res.render("forgot-password-submit-code");
		})
		.get("/new-password", unAuthenticated, (req, res) => {
			if (!req.session.resetPassword)
				return res.redirect("/forgot-password");
			res.render("forgot-password-new-password");
		})

		.post("/", unAuthenticated, async (req, res) => {
			const { email } = req.body;
			if (!validateEmail(email)) {
				req.flash("errors", { msg: "Invalid email address" });
				return res.redirect("/forgot-password");
			}
			const user = await dashBoardData.get(email);
			if (!user) {
				req.flash("errors", { msg: "This email was not found" });
				return res.redirect("/forgot-password");
			}
			const code = randomNumberApikey(6);
			try {
				await transporter.sendMail({
					from: "Aliya Official V4",
					to: email,
					subject: "Reset your password",
					html: generateEmailVerificationCode(code, "Hello, you requested a password reset for Aliya Official V4. Your verification code is below.")
				});
			}
			catch (e) {
				req.flash("errors", { msg: "Could not send the email, please try again later" });
				return res.redirect("/forgot-password");
			}
			req.session.resetPassword = {
				email,
				code
			};
			res.redirect("/forgot-password/submit-code");
			setTimeout((() => {
				delete req.session.resetPassword.code;
			}), expireVerifyCode);
		})
		.post("/submit-code", unAuthenticated, async (req, res) => {
			const { code } = req.body;
			const { resetPassword } = req.session;
			if (!resetPassword)
				return res.redirect("/forgot-password");
			if (code !== resetPassword.code) {
				req.flash("errors", { msg: "Verification code is incorrect" });
				return res.redirect("/forgot-password/submit-code");
			}
			res.redirect("/forgot-password/new-password");
		})
		.post("/new-password", unAuthenticated, async (req, res) => {
			if (!req.session.resetPassword)
				return res.redirect("/forgot-password");
			const email = req.session.resetPassword.email;
			const { password, password_confirmation } = req.body;
			if (password !== password_confirmation) {
				req.flash("errors", { msg: "Passwords do not match" });
				return res.redirect("/forgot-password/new-password");
			}
			if (password.length < 6) {
				req.flash("errors", { msg: "Password must be at least 6 characters" });
				return res.redirect("/forgot-password/new-password");
			}
			const hashPassword = bcrypt.hashSync(password, 10);
			await dashBoardData.set(email, { password: hashPassword });
			delete req.session.resetPassword;
			req.flash("success", { msg: "Password changed successfully" });
			res.redirect("/login");
		});

	return router;
};