// pm2 start deploy/ecosystem.config.cjs && pm2 save && pm2 startup
// Run exactly ONE worker process; parallelism comes from WORKER_CONCURRENCY in .env.
module.exports = {
  apps: [
    {
      name: 'dm-api',
      cwd: __dirname + '/../backend',
      script: 'src/server.js',
      instances: 1,
      env: { NODE_ENV: 'production' },
    },
    {
      name: 'dm-worker',
      cwd: __dirname + '/../backend',
      script: 'src/worker.js',
      instances: 1,
      kill_timeout: 30000, // lets the worker stop rclone and re-queue transfers on restart
      env: { NODE_ENV: 'production' },
    },
  ],
};
