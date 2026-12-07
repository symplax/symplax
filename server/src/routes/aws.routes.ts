import { Router } from 'express';
import { awsService } from '../services/aws.service';
import { authenticate } from '../middleware/auth';
import { requireAdmin } from '../middleware/requireAdmin';

const router = Router();

// Symplax's own AWS account: its buckets, its databases, signed links into its
// storage. Any signed-in user could use these until 2026-11-19, so they are
// for Symplax's admins only.
router.use(authenticate, requireAdmin);


router.get('/connectivity', async (req, res) => {
  const result = await awsService.testConnectivity();
  res.json(result);
});

// List S3 Buckets
router.get('/buckets', async (req, res) => {
  try {
    const buckets = await awsService.listBuckets();
    res.json({ success: true, buckets });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// List RDS Instances
router.get('/rds/instances', async (req, res) => {
  try {
    const instances = await awsService.listDBInstances();
    res.json({ success: true, instances });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// List RDS Clusters
router.get('/rds/clusters', async (req, res) => {
  try {
    const clusters = await awsService.listDBClusters();
    res.json({ success: true, clusters });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// Get Signed Upload URL for Backups
router.get('/backup/upload-url', async (req, res) => {
  const { bucketName, deploymentId } = req.query;

  if (!bucketName || !deploymentId) {
    return res.status(400).json({ error: 'bucketName and deploymentId are required' });
  }

  try {
    const key = `backups/${deploymentId}/${Date.now()}.tar.gz`;
    const uploadUrl = await awsService.getSignedUploadUrl(bucketName as string, key);
    res.json({ success: true, uploadUrl, key });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message });
  }
});

export default router;
