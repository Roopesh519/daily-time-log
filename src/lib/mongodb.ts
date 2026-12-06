import mongoose from 'mongoose';

let cached = global.mongoose;

if (!cached) {
  cached = global.mongoose = { conn: null, promise: null };
}

async function connectDB() {
  // Checked here rather than at import time so `next build` works without database secrets.
  const MONGODB_URI = process.env.MONGODB_URI;
  if (!MONGODB_URI) {
    throw new Error('Please define the MONGODB_URI environment variable (in .env.local or your hosting provider).');
  }

  if (cached.conn) {
    return cached.conn;
  }

  if (!cached.promise) {
    // Minimal MongoDB Atlas connection options
    const opts = {
      bufferCommands: false,
      serverSelectionTimeoutMS: 30000,
      connectTimeoutMS: 30000,
      maxPoolSize: 10,
      retryWrites: true,
      w: 'majority' as const,
      family: 4, // Force IPv4
      heartbeatFrequencyMS: 10000,
      retryReads: true,
    };

    cached.promise = mongoose.connect(MONGODB_URI, opts).then((mongoose) => {
      console.log('MongoDB connected successfully');
      return mongoose;
    }).catch((error) => {
      console.error('MongoDB connection error:', error);
      console.error('Error details:', {
        name: error.name,
        message: error.message,
        code: error.code,
        codeName: error.codeName
      });
      
      // Clear the promise on error so it can be retried
      cached.promise = null;
      throw error;
    });
  }

  try {
    cached.conn = await cached.promise;
  } catch (e) {
    cached.promise = null;
    console.error('Database connection error:', e);
    throw e;
  }

  return cached.conn;
}

export default connectDB;

declare global {
  var mongoose: any;
}