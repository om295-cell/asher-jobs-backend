const salesService = require('../services/sales.service');
const { successResponse } = require('../utils/response');

// Config (Admin edits, Sales reads)
async function getConfig(req, res, next) {
  try {
    return successResponse(res, await salesService.getSalesConfig());
  } catch (err) {
    next(err);
  }
}

async function updateConfig(req, res, next) {
  try {
    const cfg = await salesService.updateSalesConfig(req.body || {}, req.user);
    return successResponse(res, cfg, 'تم حفظ إعدادات العمولات والمكافآت بنجاح.');
  } catch (err) {
    next(err);
  }
}

// Teams (Super Admin)
async function listTeams(req, res, next) {
  try {
    return successResponse(res, await salesService.listTeams());
  } catch (err) {
    next(err);
  }
}

async function createTeam(req, res, next) {
  try {
    const team = await salesService.createTeam(req.body || {}, req.user);
    return successResponse(res, team, 'تم إنشاء فريق المبيعات بنجاح.', 201);
  } catch (err) {
    next(err);
  }
}

async function updateTeam(req, res, next) {
  try {
    const team = await salesService.updateTeam(req.params.teamId, req.body || {});
    return successResponse(res, team, 'تم تحديث بيانات الفريق.');
  } catch (err) {
    next(err);
  }
}

async function deleteTeam(req, res, next) {
  try {
    return successResponse(res, await salesService.deleteTeam(req.params.teamId), 'تم حذف الفريق.');
  } catch (err) {
    next(err);
  }
}

async function createMember(req, res, next) {
  try {
    const result = await salesService.createSalesMember(req.params.teamId, req.body || {}, req.user);
    return successResponse(res, result, 'تم إضافة عضو المبيعات بنجاح.', 201);
  } catch (err) {
    next(err);
  }
}

async function updateMember(req, res, next) {
  try {
    const result = await salesService.updateSalesMember(req.params.memberId, req.body || {});
    return successResponse(res, result, 'تم تحديث بيانات العضو.');
  } catch (err) {
    next(err);
  }
}

async function removeMember(req, res, next) {
  try {
    const result = await salesService.removeSalesMemberFromTeam(req.params.teamId, req.params.memberId);
    return successResponse(res, result, 'تمت إزالة العضو من الفريق.');
  } catch (err) {
    next(err);
  }
}

// Companies (list grouped for TL/Admin, check phone, create paid, renew paid, assign)
async function listCompanies(req, res, next) {
  try {
    const result = await salesService.listCompaniesForSalesLeader(req.user, {
      search: req.query.search || '',
      onlyMulti: req.query.onlyMulti || '',
      scope: req.query.scope || 'all',
      status: req.query.status || ''
    });
    return successResponse(res, result);
  } catch (err) {
    next(err);
  }
}

async function checkCompanyPhone(req, res, next) {
  try {
    const result = await salesService.checkCompanyByPhone(req.query.phone || '', req.user);
    return successResponse(res, result);
  } catch (err) {
    next(err);
  }
}

async function createPaidCompany(req, res, next) {
  try {
    const result = await salesService.createPaidAccountBySales(req.user, req.body || {});
    return successResponse(res, result, 'تم إنشاء حساب الشركة وتسجيل عملية البيع بنجاح.', 201);
  } catch (err) {
    next(err);
  }
}

async function renewPaidCompany(req, res, next) {
  try {
    const result = await salesService.renewPaidSubscriptionBySales(req.user, req.params.companyId, req.body || {});
    return successResponse(res, result, 'تم تجديد الاشتراك وتسجيل عملية البيع بنجاح.');
  } catch (err) {
    next(err);
  }
}

async function assignCompany(req, res, next) {
  try {
    const result = await salesService.assignAccountToMember(req.user, req.params.companyId, req.body?.targetMemberId);
    return successResponse(res, result, 'تم إسناد الحساب لعضو الفريق بنجاح.');
  } catch (err) {
    next(err);
  }
}

// Free 1-month exception requests
async function listFreeRequests(req, res, next) {
  try {
    const list = await salesService.listFreeExceptionRequests(req.user, {
      status: req.query.status || '',
      teamId: req.query.teamId || ''
    });
    return successResponse(res, list);
  } catch (err) {
    next(err);
  }
}

async function createFreeRequest(req, res, next) {
  try {
    const doc = await salesService.submitFreeExceptionRequest(req.user, req.body || {});
    return successResponse(res, doc, 'تم إرسال طلب الاشتراك المجاني لقائد الفريق للمراجعة والاعتماد.', 201);
  } catch (err) {
    next(err);
  }
}

async function reviewFreeRequest(req, res, next) {
  try {
    const result = await salesService.reviewFreeExceptionRequest(req.user, req.params.id, req.body || {});
    const msg = req.body?.action === 'approve'
      ? 'تم اعتماد طلب الاشتراك المجاني وتفعيل الحساب لمدة شهر.'
      : 'تم رفض طلب الاشتراك المجاني.';
    return successResponse(res, result, msg);
  } catch (err) {
    next(err);
  }
}

// Analytics & Insights (daily, weekly, monthly, quarterly, yearly + comparison)
async function getAnalytics(req, res, next) {
  try {
    const result = await salesService.getAnalytics(req.user, {
      period: req.query.period || 'monthly',
      referenceDate: req.query.referenceDate || null,
      teamId: req.query.teamId || ''
    });
    return successResponse(res, result);
  } catch (err) {
    next(err);
  }
}

// Admin-sent sales leads
async function listLeads(req, res, next) {
  try {
    const result = await salesService.listSalesLeads(req.user, {
      status: req.query.status || '',
      teamId: req.query.teamId || '',
      assignedToUserId: req.query.assignedToUserId || ''
    });
    return successResponse(res, result);
  } catch (err) {
    next(err);
  }
}

async function createLead(req, res, next) {
  try {
    const lead = await salesService.createSalesLead(req.user, req.body || {});
    return successResponse(res, lead, 'تم إرسال بيانات الشركة إلى عضو المبيعات بنجاح.', 201);
  } catch (err) {
    next(err);
  }
}

async function cancelLead(req, res, next) {
  try {
    const lead = await salesService.cancelSalesLead(req.user, req.params.leadId);
    return successResponse(res, lead, 'تم إلغاء الطلب.');
  } catch (err) {
    next(err);
  }
}

// Dummy 2-hour 1-use trial accounts
async function createDummyTrial(req, res, next) {
  try {
    const result = await salesService.createDummyTrialAccount(req.user, req.body || {});
    return successResponse(res, result, 'تم إنشاء الحساب التجريبي (صالح لاستخدام واحد خلال ساعتين) وإرسال إشعار لقائد الفريق والإدارة.', 201);
  } catch (err) {
    next(err);
  }
}

async function listDummyTrials(req, res, next) {
  try {
    const list = await salesService.listDummyTrialAccounts(req.user, { teamId: req.query.teamId || '' });
    return successResponse(res, list);
  } catch (err) {
    next(err);
  }
}

async function markDummyTrialsSeen(req, res, next) {
  try {
    return successResponse(res, await salesService.markDummyTrialsSeen(req.user));
  } catch (err) {
    next(err);
  }
}

// Company password reset by assigned sales rep / leader
async function resetCompanyPassword(req, res, next) {
  try {
    const result = await salesService.resetCompanyPasswordBySales(req.user, req.params.companyId, req);
    return successResponse(res, result, 'تم إعادة تعيين كلمة المرور وإرسال إشعار لقائد الفريق والمدير العام.');
  } catch (err) {
    next(err);
  }
}

async function listPasswordResets(req, res, next) {
  try {
    const list = await salesService.listSalesPasswordResets(req.user, { teamId: req.query.teamId || '' });
    return successResponse(res, list);
  } catch (err) {
    next(err);
  }
}

async function markPasswordResetsSeen(req, res, next) {
  try {
    return successResponse(res, await salesService.markPasswordResetsSeen(req.user));
  } catch (err) {
    next(err);
  }
}

// Super Admin manual sales adjustments (add / deduct for refunds or unreflected sales)
async function createAdjustment(req, res, next) {
  try {
    const doc = await salesService.createManualAdjustment(req.user, req.body || {}, req);
    const msg = doc.amountEgp < 0
      ? 'تم خصم المبلغ من أرقام العضو وإعادة احتساب العمولات والتارجت.'
      : 'تمت إضافة المبلغ إلى أرقام العضو وإعادة احتساب العمولات والتارجت.';
    return successResponse(res, doc, msg, 201);
  } catch (err) {
    next(err);
  }
}

async function deleteAdjustment(req, res, next) {
  try {
    const result = await salesService.deleteManualAdjustment(req.user, req.params.adjustmentId, req);
    return successResponse(res, result, 'تم حذف التعديل اليدوي وإعادة احتساب الأرقام.');
  } catch (err) {
    next(err);
  }
}

async function deleteSale(req, res, next) {
  try {
    const result = await salesService.deleteSaleByAdmin(req.user, req.params.saleId, req);
    return successResponse(res, result, 'تم حذف عملية البيع وإعادة احتساب الأرقام والعمولات.');
  } catch (err) {
    next(err);
  }
}

// Monthly reset archives (closed YYYY-MM snapshots)
async function listArchives(req, res, next) {
  try {
    const result = await salesService.listMonthlyArchives(req.user, {
      month: req.query.month || '',
      teamId: req.query.teamId || ''
    });
    return successResponse(res, result);
  } catch (err) {
    next(err);
  }
}

async function runArchive(req, res, next) {
  try {
    const rawMonth = req.body?.month || salesService.getPreviousCairoMonth(salesService.getCairoParts().cairoMonth);
    const force = req.body?.force !== false;
    const result = await salesService.archiveMonthSnapshot(rawMonth, { force, archivedBy: 'admin' });
    return successResponse(res, result, `تم أرشفة وتحديث شهر ${result.monthKey} بنجاح.`);
  } catch (err) {
    next(err);
  }
}

module.exports = {
  getConfig,
  updateConfig,
  listTeams,
  createTeam,
  updateTeam,
  deleteTeam,
  createMember,
  updateMember,
  removeMember,
  listCompanies,
  checkCompanyPhone,
  createPaidCompany,
  renewPaidCompany,
  assignCompany,
  listFreeRequests,
  createFreeRequest,
  reviewFreeRequest,
  listLeads,
  createLead,
  cancelLead,
  createDummyTrial,
  listDummyTrials,
  markDummyTrialsSeen,
  resetCompanyPassword,
  listPasswordResets,
  markPasswordResetsSeen,
  createAdjustment,
  deleteAdjustment,
  deleteSale,
  listArchives,
  runArchive,
  getAnalytics
};
