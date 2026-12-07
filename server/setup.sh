#!/bin/bash

# Symplax Backend Setup Script

echo "🚀 Setting up Symplax Backend..."

# Navigate to server directory
cd "$(dirname "$0")"

# Install dependencies
echo "📦 Installing dependencies..."
npm install

# Create .env file if it doesn't exist
if [ ! -f .env ]; then
    echo "📝 Creating .env file..."
    cp .env.example .env
    echo "⚠️  Please edit .env and add your PostgreSQL connection string!"
fi

# Generate Prisma Client
echo "🔧 Generating Prisma Client..."
npm run db:generate

echo ""
echo "✅ Setup complete!"
echo ""
echo "Next steps:"
echo "1. Edit server/.env and add your DATABASE_URL"
echo "2. Make sure PostgreSQL is running"
echo "3. Run: cd server && npm run db:push"
echo "4. Run: npm run dev"
echo ""
