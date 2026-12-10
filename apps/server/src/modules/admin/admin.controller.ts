import { Request, Response } from "express";
import { randomBytes } from "crypto";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { notifyPlanSubscription } from "../notifications/notification.service.js";
import { MediaCategory, MediaCollection } from "../media/media.model.js";
import {
  BibleVerse,
  BibleTranslation,
  BibleImportJob,
  BibleImportChange,
} from "../bible/bible.model.js";
import { BibleService } from "../bible/bible.service.js";
import {
  BIBLE_VERSION_KEYS,
  getCanonicalBibleCoordinates,
  parseBibleInput,
  type ManagedBibleVersion,
  type ParsedBibleVerse,
} from "../bible/bible-admin.service.js";
import { User } from "../auth/auth.model.js";
import { sendAdminCredentialsEmail } from "../auth/email.service.js";
import {
  applyToUserAccounts,
  extendAccountsForUsers,
  summariesForUsers,
  summaryForUser,
} from "../billing/admin-account.service.js";
import {
  bonusHoursPatch,
  planChangePatch,
  planChoiceFor,
  trialExtensionPatch,
} from "../billing/admin-account.rules.js";

/**
 * What a change made on the Trial management screen did to the BILLING ACCOUNT, in a sentence
 * for the admin. The screen used to say "updated" for changes that touched only the old User
 * fields and left the person on the free plan.
 */
function accountNote(result: { hadAccount: boolean; updated: number; skipped: string[] }): string {
  if (!result.hadAccount) {
    return "No billing account yet; this applies when their church is set up.";
  }
  if (result.updated > 0) {
    return result.skipped.length > 0
      ? `Billing account updated (${result.skipped.length} other left as it was).`
      : "Billing account updated.";
  }
  return `Billing account not changed: ${result.skipped[0] ?? "nothing to change"}.`;
}

export const getSystemStatus = (req: Request, res: Response) => {
  res.status(200).json({
    status: "healthy",
    version: "1.0.0",
    uptime: process.uptime(),
    database: "connected",
    lastBackup: new Date().toISOString(),
  });
};

export const getTrialAnalytics = async (req: Request, res: Response) => {
  try {
    const now = new Date();
    const oneDayAhead = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const oneWeekAhead = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
    const oneMonthAhead = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    const [
      totalUsers,
      activeTrials,
      expiredTrials,
      convertedUsers,
      expiringToday,
      expiringThisWeek,
      expiringThisMonth,
    ] = await Promise.all([
      User.countDocuments({}),
      User.countDocuments({
        $or: [
          { trialStatus: "active", trialEndDate: { $gt: now } },
          { subscriptionStatus: "trial", trialEndDate: { $gt: now } },
        ],
      }),
      User.countDocuments({
        $or: [
          { trialStatus: "expired" },
          { trialStatus: "active", trialEndDate: { $lte: now } },
        ],
      }),
      User.countDocuments({
        $or: [
          { trialStatus: "converted" },
          { subscriptionStatus: "active" },
          { accountType: "paid" },
        ],
      }),
      User.countDocuments({
        trialStatus: "active",
        trialEndDate: { $gt: now, $lte: oneDayAhead },
      }),
      User.countDocuments({
        trialStatus: "active",
        trialEndDate: { $gt: now, $lte: oneWeekAhead },
      }),
      User.countDocuments({
        trialStatus: "active",
        trialEndDate: { $gt: now, $lte: oneMonthAhead },
      }),
    ]);

    const totalTrials = activeTrials + expiredTrials + convertedUsers;
    const trialConversionRate = totalTrials > 0
      ? Number(((convertedUsers / totalTrials) * 100).toFixed(1))
      : 0;

    res.status(200).json({
      totalUsers,
      activeTrials,
      expiredTrials,
      convertedUsers,
      trialConversionRate,
      averageTrialDuration: 30, // 30-day standard free tier
      upcomingExpirations: {
        today: expiringToday,
        thisWeek: expiringThisWeek,
        thisMonth: expiringThisMonth,
      },
    });
  } catch (error: any) {
    console.error("Error fetching trial analytics:", error);
    res.status(500).json({ success: false, message: "Error fetching trial analytics" });
  }
};

export const getAdminSubscriptionUsers = async (req: Request, res: Response) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string) || 1);
    const limit = Math.max(1, Math.min(100, parseInt(req.query.limit as string) || 20));
    const skip = (page - 1) * limit;

    const searchTerm = (req.query.search as string || "").trim();
    const statusFilter = (req.query.status as string || "all").trim();
    const planFilter = (req.query.plan as string || "all").trim();
    const sortBy = (req.query.sortBy as string || "createdAt");
    const sortOrder = req.query.sortOrder === "asc" ? 1 : -1;

    const filter: any = {};
    const now = new Date();

    if (searchTerm) {
      const escaped = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const searchRegex = new RegExp(escaped, "i");
      filter.$or = [
        { email: searchRegex },
        { firstName: searchRegex },
        { lastName: searchRegex },
        { organizationName: searchRegex },
        { username: searchRegex },
      ];
    }

    if (statusFilter !== "all") {
      if (statusFilter === "active_trial") {
        filter.trialEndDate = { $gt: now };
        filter.trialStatus = { $ne: "expired" };
        filter.subscriptionStatus = { $in: ["trial", "active", "inactive", undefined] };
      } else if (statusFilter === "expiring_soon") {
        const threeDaysAhead = new Date(now.getTime() + 3 * 24 * 60 * 60 * 1000);
        filter.trialEndDate = { $gt: now, $lte: threeDaysAhead };
      } else if (statusFilter === "expired") {
        filter.$or = [
          { trialStatus: "expired" },
          { trialEndDate: { $lte: now }, trialStatus: { $ne: "converted" } },
        ];
      } else if (statusFilter === "converted" || statusFilter === "paid") {
        filter.$or = [
          { trialStatus: "converted" },
          { subscriptionStatus: "active" },
          { accountType: "paid" },
        ];
      } else if (statusFilter === "cancelled") {
        filter.subscriptionStatus = "cancelled";
      }
    }

    if (planFilter !== "all") {
      filter.planType = planFilter;
    }

    const [users, total] = await Promise.all([
      User.find(filter)
        .select("-password")
        .sort({ [sortBy]: sortOrder })
        .skip(skip)
        .limit(limit)
        .lean(),
      User.countDocuments(filter),
    ]);

    // What billing actually says about each person: the plan, trial and hands-free hours that
    // the product enforces, which can differ from the old flags shown beside it
    const accountSummaries = await summariesForUsers(users.map((u: any) => u._id));

    const formattedUsers = users.map((u: any) => {
      let computedStatus = u.trialStatus || "not_started";
      const trialEnd = u.trialEndDate ? new Date(u.trialEndDate) : null;
      const isPaid = u.subscriptionStatus === "active" || u.trialStatus === "converted";

      if (isPaid) {
        computedStatus = "active_paid";
      } else if (u.subscriptionStatus === "cancelled") {
        computedStatus = "cancelled";
      } else if (trialEnd) {
        if (now > trialEnd) {
          computedStatus = "expired";
        } else {
          computedStatus = "active_trial";
        }
      }

      const daysRemaining = trialEnd && trialEnd > now
        ? Math.ceil((trialEnd.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))
        : 0;

      return {
        ...u,
        computedStatus,
        daysRemaining,
        account: accountSummaries.get(String(u._id)) ?? null,
      };
    });

    res.status(200).json({
      success: true,
      users: formattedUsers,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit),
      },
    });
  } catch (error: any) {
    console.error("Error fetching subscription users:", error);
    res.status(500).json({ success: false, message: "Error fetching users" });
  }
};

export const extendUserTrial = async (req: Request, res: Response) => {
  try {
    const { userId } = req.params;
    const { days, targetDate, notifyUser = true } = req.body;

    if (!mongoose.isValidObjectId(userId)) {
      return res.status(400).json({ success: false, message: "Invalid user ID format" });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    const now = new Date();
    let newEndDate: Date;

    if (targetDate) {
      newEndDate = new Date(targetDate);
      if (isNaN(newEndDate.getTime()) || newEndDate <= now) {
        return res.status(400).json({
          success: false,
          message: "Target date must be a valid future date",
        });
      }
    } else {
      const extensionDays = parseInt(days, 10);
      if (isNaN(extensionDays) || extensionDays <= 0) {
        return res.status(400).json({
          success: false,
          message: "Please specify a valid number of days to extend",
        });
      }

      const baseDate = (user.trialEndDate && new Date(user.trialEndDate) > now)
        ? new Date(user.trialEndDate)
        : now;

      newEndDate = new Date(baseDate.getTime() + extensionDays * 24 * 60 * 60 * 1000);
    }

    user.trialEndDate = newEndDate;
    user.trialStatus = "active";
    user.subscriptionStatus = "trial";
    if (!user.trialStartDate) {
      user.trialStartDate = now;
    }
    await user.save();

    // The product reads the billing account, not these User fields: extend it too, or the
    // person keeps the plan they had
    const accountResult = await applyToUserAccounts(user._id, (account) =>
      trialExtensionPatch(account, newEndDate, now),
    );

    if (notifyUser) {
      notifyPlanSubscription(user._id, `Trial Extended until ${newEndDate.toLocaleDateString()}`).catch(() => {});
    }

    res.status(200).json({
      success: true,
      message: `Trial successfully extended to ${newEndDate.toLocaleDateString()}. ${accountNote(accountResult)}`,
      account: await summaryForUser(user._id),
      user: {
        id: user._id,
        trialStatus: user.trialStatus,
        subscriptionStatus: user.subscriptionStatus,
        trialStartDate: user.trialStartDate,
        trialEndDate: user.trialEndDate,
      },
    });
  } catch (error: any) {
    console.error("Error extending user trial:", error);
    res.status(500).json({ success: false, message: error.message || "Error extending trial" });
  }
};

export const updateUserSubscriptionPlan = async (req: Request, res: Response) => {
  try {
    const { userId } = req.params;
    const { planType, accountType, subscriptionStatus, trialStatus } = req.body;

    if (!mongoose.isValidObjectId(userId)) {
      return res.status(400).json({ success: false, message: "Invalid user ID format" });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    if (planType !== undefined) user.planType = planType;
    if (accountType !== undefined) user.accountType = accountType;
    if (subscriptionStatus !== undefined) user.subscriptionStatus = subscriptionStatus;
    if (trialStatus !== undefined) user.trialStatus = trialStatus;

    await user.save();

    // The same choice applied to the billing account, which is what sets their hands-free
    // hours and unlocks features. The old tiers (starter, cloud_pro ...) all mean "paid" now.
    const choice = planChoiceFor({
      planType: user.planType,
      accountType: user.accountType,
      subscriptionStatus: user.subscriptionStatus,
      trialStatus: user.trialStatus,
    });
    const now = new Date();
    const trialEnd = user.trialEndDate ? new Date(user.trialEndDate) : null;
    const accountResult = await applyToUserAccounts(user._id, (account) =>
      planChangePatch(account, choice, { trialEnd, now }),
    );

    res.status(200).json({
      success: true,
      message: `Subscription plan updated. ${accountNote(accountResult)}`,
      account: await summaryForUser(user._id),
      user: {
        id: user._id,
        planType: user.planType,
        accountType: user.accountType,
        subscriptionStatus: user.subscriptionStatus,
        trialStatus: user.trialStatus,
        trialEndDate: user.trialEndDate,
      },
    });
  } catch (error: any) {
    console.error("Error updating user subscription:", error);
    res.status(500).json({ success: false, message: error.message || "Error updating subscription" });
  }
};

/**
 * Give every church on a person's account extra hands-free hours, on top of their plan.
 *
 * Absolute: the number is what the account ends up with, and 0 takes the grant away. This is
 * the one tool that changes how long somebody can use hands-free Bible for; before it, no
 * admin screen could.
 */
export const setUserBonusHours = async (req: Request, res: Response) => {
  try {
    const { userId } = req.params;
    if (!mongoose.isValidObjectId(userId)) {
      return res.status(400).json({ success: false, message: "Invalid user ID format" });
    }
    const user = await User.findById(userId).select("_id email");
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    const outcome = bonusHoursPatch(req.body?.hours);
    if ("skipped" in outcome) {
      return res.status(400).json({ success: false, message: outcome.skipped });
    }

    const result = await applyToUserAccounts(user._id, () => outcome);
    if (!result.hadAccount) {
      return res.status(409).json({
        success: false,
        message: "This person has no billing account yet, so there is nothing to add hours to.",
      });
    }

    console.info(
      `[Admin] Hands-free hours set to ${outcome.patch.set.bonusHours} for ${user.email} (${userId}) by ${(req as any).user?._id ?? "admin"}`,
    );
    res.status(200).json({
      success: true,
      message: `Extra hands-free hours set to ${outcome.patch.set.bonusHours} for every church on their account.`,
      account: await summaryForUser(user._id),
    });
  } catch (error: any) {
    console.error("Error setting bonus hours:", error);
    res.status(500).json({ success: false, message: error.message || "Error setting hours" });
  }
};

export const bulkExtendUserTrials = async (req: Request, res: Response) => {
  try {
    const { target, planType, userIds, days = 30, targetDate, notifyUsers = false } = req.body;
    const now = new Date();
    const extensionDays = parseInt(days, 10);

    if (!targetDate && (isNaN(extensionDays) || extensionDays <= 0)) {
      return res.status(400).json({
        success: false,
        message: "Please provide a valid number of days or target date to extend",
      });
    }

    let modifiedCount = 0;
    // Who got which new end date, so the same change can be made on their billing accounts
    const accountPairs: { userId: any; newEnd: Date }[] = [];

    if (target === "all_expired") {
      // Find all users whose trial has lapsed
      const newEndDate = targetDate
        ? new Date(targetDate)
        : new Date(now.getTime() + extensionDays * 24 * 60 * 60 * 1000);

      const filter = {
        $or: [
          { trialStatus: "expired" },
          { trialEndDate: { $lte: now }, trialStatus: { $ne: "converted" } },
        ],
      };

      // Taken BEFORE the update, which changes what the filter matches
      const lapsedIds = await User.find(filter).distinct("_id");
      lapsedIds.forEach((id: any) => accountPairs.push({ userId: id, newEnd: newEndDate }));

      const result = await User.updateMany(filter, {
        $set: {
          trialEndDate: newEndDate,
          trialStatus: "active",
          subscriptionStatus: "trial",
        },
      });

      modifiedCount = result.modifiedCount;
    } else if (target === "by_tier") {
      if (!planType || typeof planType !== "string") {
        return res.status(400).json({
          success: false,
          message: "Please specify a plan tier to extend",
        });
      }

      const users = await User.find({ planType }).select("_id trialEndDate trialStatus");
      const ops = users.map((u: any) => {
        let newEnd: Date;
        if (targetDate) {
          newEnd = new Date(targetDate);
        } else {
          const baseDate = u.trialEndDate && new Date(u.trialEndDate) > now
            ? new Date(u.trialEndDate)
            : now;
          newEnd = new Date(baseDate.getTime() + extensionDays * 24 * 60 * 60 * 1000);
        }

        return {
          updateOne: {
            filter: { _id: u._id },
            update: {
              $set: {
                trialEndDate: newEnd,
                trialStatus: "active" as const,
                subscriptionStatus: "trial" as const,
              },
            },
          },
        };
      });

      ops.forEach((op: any) =>
        accountPairs.push({
          userId: op.updateOne.filter._id,
          newEnd: op.updateOne.update.$set.trialEndDate,
        }),
      );
      if (ops.length > 0) {
        const result = await User.bulkWrite(ops as any, { ordered: false });
        modifiedCount = result.modifiedCount || ops.length;
      }
    } else if (target === "selected_users") {
      if (!Array.isArray(userIds) || userIds.length === 0) {
        return res.status(400).json({
          success: false,
          message: "Please provide a list of user IDs to extend",
        });
      }

      const validIds = userIds.filter((id: string) => mongoose.isValidObjectId(id));
      const users = await User.find({ _id: { $in: validIds } }).select("_id trialEndDate");

      const ops = users.map((u: any) => {
        let newEnd: Date;
        if (targetDate) {
          newEnd = new Date(targetDate);
        } else {
          const baseDate = u.trialEndDate && new Date(u.trialEndDate) > now
            ? new Date(u.trialEndDate)
            : now;
          newEnd = new Date(baseDate.getTime() + extensionDays * 24 * 60 * 60 * 1000);
        }

        return {
          updateOne: {
            filter: { _id: u._id },
            update: {
              $set: {
                trialEndDate: newEnd,
                trialStatus: "active" as const,
                subscriptionStatus: "trial" as const,
              },
            },
          },
        };
      });

      ops.forEach((op: any) =>
        accountPairs.push({
          userId: op.updateOne.filter._id,
          newEnd: op.updateOne.update.$set.trialEndDate,
        }),
      );
      if (ops.length > 0) {
        const result = await User.bulkWrite(ops as any, { ordered: false });
        modifiedCount = result.modifiedCount || ops.length;
      }
    } else {
      return res.status(400).json({
        success: false,
        message: "Invalid target scope. Must be 'all_expired', 'by_tier', or 'selected_users'",
      });
    }

    // The product reads the billing account, so extend those too. Paid accounts are left alone.
    const accounts = await extendAccountsForUsers(
      accountPairs.filter((pair) => !Number.isNaN(pair.newEnd.getTime())),
    );

    res.status(200).json({
      success: true,
      count: modifiedCount,
      accountsUpdated: accounts.updated,
      accountsSkippedPaid: accounts.skippedPaid,
      message:
        `Successfully extended subscription deadline for ${modifiedCount} user(s). ` +
        `Billing accounts extended: ${accounts.updated}` +
        (accounts.skippedPaid > 0 ? ` (${accounts.skippedPaid} paid left as they were).` : "."),
    });
  } catch (error: any) {
    console.error("Error in bulkExtendUserTrials:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Server error during bulk extension",
    });
  }
};

export const getUserMetrics = (req: Request, res: Response) => {
  res.status(200).json({
    totalRegistrations: 4521,
    dailySignups: 42,
    weeklySignups: 210,
    monthlySignups: 854,
    activeUsers: 3102,
    organizationsCreated: 154,
    emailVerificationRate: 94.2,
  });
};

export const getRevenueData = (req: Request, res: Response) => {
  res.status(200).json({
    totalRevenue: 125400,
    monthlyRecurringRevenue: 15400,
    averageRevenuePerUser: 42.5,
    trialToPayingConversion: 45.2,
    churnRate: 1.2,
    lifetimeValue: 1240,
  });
};

export const getSystemMetrics = (req: Request, res: Response) => {
  res.status(200).json({
    emailsSent: 15240,
    emailDeliveryRate: 99.4,
    notificationsSent: 45210,
    systemUptime: 99.99,
    databaseSize: "24.5 GB",
    activeConnections: 154,
  });
};

function normalizeEmail(value: unknown) {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

function generateTempPassword() {
  return randomBytes(12).toString("base64url");
}

function toAdminAccountRow(user: any) {
  return {
    id: user._id,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName,
    role: user.role,
    isActive: !!user.isActive,
    mustChangePassword: !!user.mustChangePassword,
    roleId: user.roleId?._id ?? user.roleId ?? null,
    roleName: user.roleId?.name ?? null,
    lastLogin: user.lastLoginAt ?? null,
    createdAt: user.createdAt,
  };
}

const MIN_ACTIVE_SUPERADMINS = 1;

async function wouldRemoveLastActiveSuperadmin(targetUserId: string) {
  const target = await User.findById(targetUserId);
  if (!target || target.role !== "superadmin") return false;
  const activeSuperadmins = await User.countDocuments({ role: "superadmin", isActive: true });
  return activeSuperadmins <= MIN_ACTIVE_SUPERADMINS;
}

export const getAdminAccounts = async (req: Request, res: Response) => {
  try {
    const admins = await User.find({ role: { $in: ["admin", "superadmin"] } })
      .select("-password")
      .populate("roleId", "name permissions")
      .sort({ createdAt: -1 })
      .lean();
    return res.json(admins.map(toAdminAccountRow));
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const createAdminAccount = async (req: Request, res: Response) => {
  try {
    const email = normalizeEmail(req.body.email);
    const firstName = typeof req.body.firstName === "string" ? req.body.firstName.trim() : "";
    const lastName = typeof req.body.lastName === "string" ? req.body.lastName.trim() : "";
    const role = req.body.role === "superadmin" ? "superadmin" : "admin";
    const roleId = role === "admin" && req.body.roleId ? req.body.roleId : null;

    if (!email || !firstName) {
      return res.status(400).json({ success: false, message: "A valid email and first name are required" });
    }
    if (await User.findOne({ email })) {
      return res.status(409).json({ success: false, message: "An account with this email already exists" });
    }

    const tempPassword = generateTempPassword();
    const user = await User.create({
      username: email,
      email,
      password: await bcrypt.hash(tempPassword, 12),
      firstName,
      lastName,
      role,
      roleId,
      isActive: true,
      emailVerified: true,
      mustChangePassword: true,
    });

    const frontendUrl = (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/$/, "");
    let emailSent = true;
    try {
      const populated = await user.populate("roleId", "name");
      await sendAdminCredentialsEmail(email, firstName, tempPassword, {
        roleName: role === "superadmin" ? "Super Admin" : (populated.roleId as any)?.name,
        loginUrl: `${frontendUrl}/admin/login`,
      });
      console.log("[Admin] credentials email sent to", email);
    } catch (emailError: any) {
      emailSent = false;
      console.error("[Admin] failed to send credentials email:", emailError.message);
    }

    const populatedUser = await User.findById(user._id).select("-password").populate("roleId", "name permissions").lean();
    return res.status(201).json({
      success: true,
      account: toAdminAccountRow(populatedUser),
      emailSent,
      warning: emailSent ? undefined : "Account created, but the credentials email failed to send. Use Reset Password to retry.",
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const updateAdminRole = async (req: Request, res: Response) => {
  try {
    const target = await User.findById(req.params.id);
    if (!target) return res.status(404).json({ success: false, message: "Admin account not found" });
    if (target.role !== "admin") {
      return res.status(400).json({ success: false, message: "Only admin accounts can be assigned a custom role" });
    }
    target.roleId = req.body.roleId || null;
    await target.save();
    const populated = await User.findById(target._id).select("-password").populate("roleId", "name permissions").lean();
    return res.json({ success: true, account: toAdminAccountRow(populated) });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const suspendAdmin = async (req: Request, res: Response) => {
  try {
    const requester = (req as any).user;
    if (String(requester._id) === String(req.params.id)) {
      return res.status(400).json({ success: false, message: "You cannot suspend your own account" });
    }
    const target = await User.findById(req.params.id);
    if (!target) return res.status(404).json({ success: false, message: "Admin account not found" });
    if (target.isActive && (await wouldRemoveLastActiveSuperadmin(req.params.id))) {
      return res.status(400).json({ success: false, message: "Cannot suspend the last active superadmin" });
    }
    target.isActive = !target.isActive;
    await target.save();
    const populated = await User.findById(target._id).select("-password").populate("roleId", "name permissions").lean();
    return res.json({ success: true, account: toAdminAccountRow(populated) });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const deleteAdmin = async (req: Request, res: Response) => {
  try {
    const requester = (req as any).user;
    if (String(requester._id) === String(req.params.id)) {
      return res.status(400).json({ success: false, message: "You cannot delete your own account" });
    }
    if (await wouldRemoveLastActiveSuperadmin(req.params.id)) {
      return res.status(400).json({ success: false, message: "Cannot delete the last active superadmin" });
    }
    const deleted = await User.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ success: false, message: "Admin account not found" });
    return res.json({ success: true });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const resetAdminPassword = async (req: Request, res: Response) => {
  try {
    const target = await User.findById(req.params.id).populate("roleId", "name");
    if (!target) return res.status(404).json({ success: false, message: "Admin account not found" });

    const tempPassword = generateTempPassword();
    target.password = await bcrypt.hash(tempPassword, 12);
    target.mustChangePassword = true;
    await target.save();

    const frontendUrl = (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/$/, "");
    let emailSent = true;
    try {
      await sendAdminCredentialsEmail(target.email, target.firstName, tempPassword, {
        roleName: target.role === "superadmin" ? "Super Admin" : (target.roleId as any)?.name,
        isReset: true,
        loginUrl: `${frontendUrl}/admin/login`,
      });
      console.log("[Admin] password reset email sent to", target.email);
    } catch (emailError: any) {
      emailSent = false;
      console.error("[Admin] failed to send password reset email:", emailError.message);
    }

    return res.json({
      success: true,
      emailSent,
      warning: emailSent ? undefined : "Password was reset, but the notification email failed to send.",
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// --- Media Taxonomy Endpoints ---
export const getMediaCategories = async (req: Request, res: Response) => {
  try {
    const categories = await MediaCategory.find().sort({ sortOrder: 1 });
    res.status(200).json(categories);
  } catch (error) {
    res
      .status(500)
      .json({ success: false, message: "Error fetching categories" });
  }
};

export const createMediaCategory = async (req: Request, res: Response) => {
  try {
    const category = new MediaCategory(req.body);
    await category.save();
    res.status(201).json(category);
  } catch (error: any) {
    res.status(400).json({ success: false, message: error.message });
  }
};

export const getMediaCollections = async (req: Request, res: Response) => {
  try {
    const collections = await MediaCollection.find().sort({ sortOrder: 1 });
    res.status(200).json(collections);
  } catch (error) {
    res
      .status(500)
      .json({ success: false, message: "Error fetching collections" });
  }
};

export const createMediaCollection = async (req: Request, res: Response) => {
  try {
    const collection = new MediaCollection(req.body);
    await collection.save();
    res.status(201).json(collection);
  } catch (error: any) {
    res.status(400).json({ success: false, message: error.message });
  }
};

// ── Bible Translation Seed (Admin Only) ───────────────────────────────────────

const OT_BOOKS = new Set([
  "Genesis",
  "Exodus",
  "Leviticus",
  "Numbers",
  "Deuteronomy",
  "Joshua",
  "Judges",
  "Ruth",
  "1 Samuel",
  "2 Samuel",
  "1 Kings",
  "2 Kings",
  "1 Chronicles",
  "2 Chronicles",
  "Ezra",
  "Nehemiah",
  "Esther",
  "Job",
  "Psalms",
  "Proverbs",
  "Ecclesiastes",
  "Song of Solomon",
  "Isaiah",
  "Jeremiah",
  "Lamentations",
  "Ezekiel",
  "Daniel",
  "Hosea",
  "Joel",
  "Amos",
  "Obadiah",
  "Jonah",
  "Micah",
  "Nahum",
  "Habakkuk",
  "Zephaniah",
  "Haggai",
  "Zechariah",
  "Malachi",
]);

/**
 * POST /api/admin/seed-bible
 * Body: { version: 'amp'|'msg', verses: [{ book, chapter, verse, text }] }
 *
 * Accepts pre-converted flat verse data and upserts it into MongoDB.
 * Use this to push AMP/MSG text to the deployed production server.
 */
export const seedBibleTranslation = async (req: Request, res: Response) => {
  try {
    const { version, verses } = req.body;
    const validVersions = BIBLE_VERSION_KEYS;

    if (!validVersions.includes(version)) {
      return res
        .status(400)
        .json({
          success: false,
          message: `Invalid version. Must be one of: ${validVersions.join(", ")}`,
        });
    }
    if (!Array.isArray(verses) || verses.length === 0) {
      return res
        .status(400)
        .json({
          success: false,
          message: "verses array is required and must not be empty",
        });
    }

    const nonEmpty = verses.filter(
      (v: any) => v.text && v.text.trim().length > 0,
    );
    console.log(
      `[Bible Seed] Upserting ${nonEmpty.length} ${version.toUpperCase()} verses...`,
    );

    const BATCH_SIZE = 1000;
    let written = 0;

    for (let i = 0; i < nonEmpty.length; i += BATCH_SIZE) {
      const batch = nonEmpty.slice(i, i + BATCH_SIZE);
      const operations = batch.map((v: any) => ({
        updateOne: {
          filter: { bookName: v.book, chapter: v.chapter, verse: v.verse },
          update: {
            $set: {
              bookName: v.book,
              testament: OT_BOOKS.has(v.book) ? "old" : "new",
              chapter: v.chapter,
              verse: v.verse,
              [version]: v.text,
            } as any,
          },
          upsert: true,
        },
      }));
      await BibleVerse.bulkWrite(operations, { ordered: false });
      written += batch.length;
    }

    console.log(
      `[Bible Seed] ✅ ${version.toUpperCase()}: ${written} verses written to DB`,
    );
    nonEmpty.forEach((item: any) => BibleService.upsertMemoryVerse(
      version, item.book, Number(item.chapter), Number(item.verse), item.text.trim(),
    ));
    res.status(200).json({ success: true, version, written });
  } catch (error: any) {
    console.error("[Bible Seed] Error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};

const isManagedVersion = (value: unknown): value is ManagedBibleVersion =>
  BIBLE_VERSION_KEYS.includes(String(value).toLowerCase() as ManagedBibleVersion);

const loadExistingBibleText = async (
  version: ManagedBibleVersion,
  verses: ParsedBibleVerse[],
) => {
  const result = new Map<string, string | null>();
  const batchSize = 500;
  for (let index = 0; index < verses.length; index += batchSize) {
    const batch = verses.slice(index, index + batchSize);
    const rows = await BibleVerse.find(
      {
        $or: batch.map(item => ({
          bookName: item.book,
          chapter: item.chapter,
          verse: item.verse,
        })),
      },
      { bookName: 1, chapter: 1, verse: 1, [version]: 1 },
    ).lean();
    for (const item of rows as any[]) {
      const text = typeof item[version] === "string" ? item[version].trim() : "";
      result.set(
        `${item.bookName}|${item.chapter}|${item.verse}`,
        text || null,
      );
    }
  }
  return result;
};

export const previewBibleImport = async (req: Request, res: Response) => {
  const { version, text } = req.body;
  if (!isManagedVersion(version)) {
    return res.status(400).json({ success: false, message: "Unsupported Bible version" });
  }
  if (typeof text !== "string") {
    return res.status(400).json({ success: false, message: "text is required" });
  }

  const parsed = parseBibleInput(text);
  const existingText = await loadExistingBibleText(version, parsed.verses);
  const alreadyPopulated = parsed.verses.filter(item =>
    Boolean(existingText.get(`${item.book}|${item.chapter}|${item.verse}`)),
  ).length;

  return res.json({
    success: true,
    version,
    summary: {
      parsed: parsed.verses.length,
      issues: parsed.issues.length,
      duplicates: parsed.duplicates.length,
      alreadyPopulated,
      fillable: parsed.verses.length - alreadyPopulated,
    },
    verses: parsed.verses,
    issues: parsed.issues,
    duplicates: parsed.duplicates,
  });
};

const writeBibleVerses = async (
  version: ManagedBibleVersion,
  verses: ParsedBibleVerse[],
) => {
  const operations = verses.map(item => ({
    updateOne: {
      filter: { bookName: item.book, chapter: item.chapter, verse: item.verse },
      update: {
        $set: {
          bookName: item.book,
          testament: OT_BOOKS.has(item.book) ? "old" : "new",
          chapter: item.chapter,
          verse: item.verse,
          [version]: item.text,
        },
      },
      upsert: true,
    },
  }));
  if (!operations.length) return 0;
  const result = await BibleVerse.bulkWrite(operations as any, { ordered: false });
  BibleService.invalidateCache();
  verses.forEach(item => BibleService.upsertMemoryVerse(
    version, item.book, item.chapter, item.verse, item.text,
  ));
  return result.modifiedCount + result.upsertedCount;
};

export const commitBibleImport = async (req: Request, res: Response) => {
  try {
    const {
      version, verses, mode = "fill-missing",
      sourceName = "", provenance = "", license = "",
    } = req.body;
    if (!isManagedVersion(version) || !Array.isArray(verses)) {
      return res.status(400).json({ success: false, message: "version and verses are required" });
    }
    if (mode !== "fill-missing" && mode !== "overwrite") {
      return res.status(400).json({ success: false, message: "mode must be fill-missing or overwrite" });
    }
    const parsedCommit = parseBibleInput(JSON.stringify(verses));
    if (parsedCommit.issues.length || parsedCommit.duplicates.length) {
      return res.status(400).json({
        success: false,
        message: "Import contains invalid or duplicate verse references",
        issues: parsedCommit.issues,
        duplicates: parsedCommit.duplicates,
      });
    }
    const validated = parsedCommit.verses;
    const existingMap = await loadExistingBibleText(version, validated);
    const effective = validated.filter(item =>
      mode === "overwrite" || !existingMap.get(`${item.book}|${item.chapter}|${item.verse}`),
    );
    const written = await writeBibleVerses(version, effective);
    const job = await BibleImportJob.create({
      version, mode, sourceName, provenance, license,
      received: verses.length, written, status: "completed",
    });
    if (effective.length) {
      await BibleImportChange.insertMany(effective.map(item => ({
        jobId: job._id,
        bookName: item.book,
        chapter: item.chapter,
        verse: item.verse,
        previousText: existingMap.get(`${item.book}|${item.chapter}|${item.verse}`) || null,
        newText: item.text,
      })));
    }
    await BibleTranslation.findOneAndUpdate(
      { code: version },
      {
        $set: {
          displayName: version.toUpperCase(), source: sourceName,
          license, lastImportedAt: new Date(),
        },
        $inc: { revision: 1 },
      },
      { upsert: true },
    );
    return res.json({ success: true, version, mode, received: verses.length, written, jobId: job._id });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const getBibleImportHistory = async (req: Request, res: Response) => {
  const query = isManagedVersion(req.query.version) ? { version: req.query.version } : {};
  const jobs = await BibleImportJob.find(query).sort({ createdAt: -1 }).limit(20).lean();
  return res.json({ success: true, jobs });
};

export const rollbackBibleImport = async (req: Request, res: Response) => {
  try {
    const job = await BibleImportJob.findById(req.params.id);
    if (!job) return res.status(404).json({ success: false, message: "Import not found" });
    if (job.status === "rolled-back") {
      return res.status(409).json({ success: false, message: "Import has already been rolled back" });
    }
    const version = job.version as ManagedBibleVersion;
    const changes = await BibleImportChange.find({ jobId: job._id }).lean();
    const operations = changes.map((change: any) => ({
      updateOne: {
        filter: { bookName: change.bookName, chapter: change.chapter, verse: change.verse },
        update: change.previousText
          ? { $set: { [version]: change.previousText } }
          : { $unset: { [version]: 1 } },
      },
    }));
    if (operations.length) await BibleVerse.bulkWrite(operations as any, { ordered: false });
    job.status = "rolled-back";
    await job.save();
    await BibleTranslation.findOneAndUpdate({ code: version }, { $inc: { revision: 1 } });
    BibleService.invalidateCache();
    // Update restored values in memory; removed values become DB fallbacks.
    changes.filter((change: any) => change.previousText).forEach((change: any) =>
      BibleService.upsertMemoryVerse(version, change.bookName, change.chapter, change.verse, change.previousText),
    );
    changes.filter((change: any) => !change.previousText).forEach((change: any) =>
      BibleService.removeMemoryVerse(version, change.bookName, change.chapter, change.verse),
    );
    return res.json({ success: true, restored: changes.length });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const getManagedBibleVerses = async (req: Request, res: Response) => {
  try {
    const version = String(req.query.version || "kjv").toLowerCase();
    if (!isManagedVersion(version)) {
      return res.status(400).json({ success: false, message: "Unsupported Bible version" });
    }
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
    const query: any = {};
    if (req.query.book) query.bookName = String(req.query.book);
    if (req.query.chapter) query.chapter = Number(req.query.chapter);
    if (req.query.missingOnly === "true") {
      query.$or = [{ [version]: { $exists: false } }, { [version]: "" }, { [version]: null }];
    }
    const [rows, total] = await Promise.all([
      BibleVerse.find(query, { bookName: 1, chapter: 1, verse: 1, [version]: 1 })
        .sort({ bookName: 1, chapter: 1, verse: 1 })
        .skip((page - 1) * limit).limit(limit).lean(),
      BibleVerse.countDocuments(query),
    ]);
    return res.json({
      success: true, version, page, limit, total,
      verses: rows.map((row: any) => ({
        id: row._id, book: row.bookName, chapter: row.chapter,
        verse: row.verse, text: row[version] || "",
      })),
    });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

export const updateManagedBibleVerse = async (req: Request, res: Response) => {
  try {
    const { version, book, chapter, verse, text } = req.body;
    if (!isManagedVersion(version) || !book || !Number.isInteger(Number(chapter)) ||
        !Number.isInteger(Number(verse)) || typeof text !== "string" || !text.trim()) {
      return res.status(400).json({ success: false, message: "Valid version, reference, and text are required" });
    }
    const updated = await BibleVerse.findOneAndUpdate(
      { bookName: String(book), chapter: Number(chapter), verse: Number(verse) },
      { $set: { [version]: text.trim() } },
      { new: true },
    );
    if (!updated) return res.status(404).json({ success: false, message: "Verse reference not found" });
    BibleService.upsertMemoryVerse(version, String(book), Number(chapter), Number(verse), text.trim());
    await BibleTranslation.findOneAndUpdate(
      { code: version },
      { $setOnInsert: { displayName: version.toUpperCase() }, $inc: { revision: 1 } },
      { upsert: true },
    );
    return res.json({ success: true });
  } catch (error: any) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * GET /api/admin/bible-coverage
 * Returns verse counts per version to check what's missing in the DB.
 */
export const getBibleCoverage = async (req: Request, res: Response) => {
  try {
    const canonical = getCanonicalBibleCoordinates();
    const coverage: Record<string, number> = Object.fromEntries(
      BIBLE_VERSION_KEYS.map(version => [version, 0]),
    );
    const projection = Object.fromEntries([
      ["bookName", 1], ["chapter", 1], ["verse", 1],
      ...BIBLE_VERSION_KEYS.map(version => [version, 1]),
    ]);
    const rows = await BibleVerse.find({}, projection).lean();
    let invalidCoordinates = 0;
    for (const row of rows as any[]) {
      if (!canonical.has(`${row.bookName}|${row.chapter}|${row.verse}`)) {
        invalidCoordinates += 1;
        continue;
      }
      for (const version of BIBLE_VERSION_KEYS) {
        if (typeof row[version] === "string" && row[version].trim()) {
          coverage[version] += 1;
        }
      }
    }
    res.json({
      success: true,
      total: canonical.size,
      coverage,
      invalidCoordinates,
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

/**
 * POST /api/admin/migrate-bible-books
 * Renames mismatched bookName values in the BibleVerse collection to canonical names.
 * Fixes: Psalm→Psalms, Song of Songs→Song of Solomon, I Samuel→1 Samuel, etc.
 * Safe to run multiple times.
 */
export const migrateBibleBookNames = async (req: Request, res: Response) => {
  const RENAMES: { from: string; to: string }[] = [
    { from: "Psalm", to: "Psalms" },
    { from: "Song of Songs", to: "Song of Solomon" },
    { from: "I Samuel", to: "1 Samuel" },
    { from: "II Samuel", to: "2 Samuel" },
    { from: "I Kings", to: "1 Kings" },
    { from: "II Kings", to: "2 Kings" },
    { from: "I Chronicles", to: "1 Chronicles" },
    { from: "II Chronicles", to: "2 Chronicles" },
    { from: "I Corinthians", to: "1 Corinthians" },
    { from: "II Corinthians", to: "2 Corinthians" },
    { from: "I Thessalonians", to: "1 Thessalonians" },
    { from: "II Thessalonians", to: "2 Thessalonians" },
    { from: "I Timothy", to: "1 Timothy" },
    { from: "II Timothy", to: "2 Timothy" },
    { from: "I Peter", to: "1 Peter" },
    { from: "II Peter", to: "2 Peter" },
    { from: "I John", to: "1 John" },
    { from: "II John", to: "2 John" },
    { from: "III John", to: "3 John" },
  ];

  try {
    const results: { from: string; to: string; count: number }[] = [];
    let totalRenamed = 0;

    for (const { from, to } of RENAMES) {
      const result = await BibleVerse.updateMany(
        { bookName: from },
        { $set: { bookName: to } },
      );
      if (result.modifiedCount > 0) {
        results.push({ from, to, count: result.modifiedCount });
        totalRenamed += result.modifiedCount;
      }
    }

    console.log(
      `[Bible Migration] ✅ Renamed ${totalRenamed} documents across ${results.length} book name fixes`,
    );
    if (totalRenamed > 0) {
      await BibleTranslation.updateMany({}, { $inc: { revision: 1 } });
      BibleService.invalidateCache();
    }
    res.json({ success: true, totalRenamed, results });
  } catch (error: any) {
    console.error("[Bible Migration] Error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
};
