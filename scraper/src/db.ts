import { MongoClient, Db } from "mongodb";

let client: MongoClient | null = null;
let dbInstance: Db | null = null;

export async function getDb(dbName = "rokuyomu"): Promise<Db> {
  if (dbInstance) return dbInstance;

  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error("MONGODB_URI is not set in environment variables");
  }

  if (!client) {
    const mongoClient = new MongoClient(uri, { serverSelectionTimeoutMS: 10_000 });
    try {
      await mongoClient.connect();
      client = mongoClient;
    } catch (error) {
      await mongoClient.close().catch(() => undefined);
      throw error;
    }
  }

  dbInstance = client.db(dbName);
  return dbInstance;
}