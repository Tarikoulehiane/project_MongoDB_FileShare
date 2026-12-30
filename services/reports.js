const Report = require('../models/Report');

function publicLookup(from, localField, as, projection) {
  return {
    $lookup: {
      from, localField, foreignField: '_id',
      pipeline: [{ $project: projection }],
      as,
    },
  };
}

function listReports() {
  // Les champs autorisés sont sélectionnés au sein de chaque jointure.
  const identity = { _id: 0, nom: 1, email: 1 };
  return Report.aggregate([
    { $sort: { createdAt: -1, _id: -1 } },
    publicLookup('fs.files', 'fileId', 'file', { filename: 1, 'metadata.ownerId': 1 }),
    { $set: { file: { $ifNull: [{ $first: '$file' }, null] } } },
    publicLookup('users', 'file.metadata.ownerId', 'owner', identity),
    publicLookup('users', 'reporterId', 'reporter', identity),
    { $set: {
      owner: { $ifNull: [{ $first: '$owner' }, null] },
      reporter: { $ifNull: [{ $first: '$reporter' }, null] },
    } },
  ]);
}

function resolveFileReports(fileId) {
  return Report.updateMany({ fileId, status: { $ne: 'resolved' } }, {
    $set: { status: 'resolved', resolvedAt: new Date() },
  });
}

module.exports = { listReports, resolveFileReports };
