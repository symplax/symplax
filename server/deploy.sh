#!/bin/bash

# Symplax EC2 Deployment Script

echo "🚀 Starting Symplax Backend Deployment..."

# Check if Docker is installed
if ! [ -x "$(command -v docker)" ]; then
  echo "📦 Installing Docker..."
  sudo apt-get update
  sudo apt-get install -y docker.io docker-compose
  sudo systemctl start docker
  sudo systemctl enable docker
  sudo usermod -aG docker $USER
  echo "⚠️  Docker installed. Please log out and log back in to run docker without sudo!"
fi

# Navigate to the server directory
cd "$(dirname "$0")"

# Create production .env if it doesn't exist
if [ ! -f .env ]; then
    echo "📝 Creating .env from .env.example..."
    cp .env.example .env
    echo "⚠️  Please edit the .env file with your production secrets before running again!"
    exit 1
fi

# Upgrade to Docker Compose v2 if still on v1
if docker-compose version 2>/dev/null | grep -q "1\.29"; then
  echo "⬆️  Upgrading docker-compose to v2..."
  sudo curl -SL https://github.com/docker/compose/releases/download/v2.24.6/docker-compose-linux-x86_64 -o /usr/local/bin/docker-compose
  sudo chmod +x /usr/local/bin/docker-compose
fi

# Build and start the containers
echo "🏗️  Building and starting containers..."
docker compose up -d --build

# Remove dangling images left over from the build
echo "🧹 Cleaning up old images..."
docker image prune -f

# Wait for database to be ready
echo "⏳ Waiting for database..."
sleep 5

# Run database migrations
echo "🔧 Running database migrations..."
docker compose exec -T symplax-api npx prisma db push

echo ""
echo "✅ Backend is live at https://api.symplax.com"
echo "📊 Monitoring database and proxy status..."
docker compose ps

