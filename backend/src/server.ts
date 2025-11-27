import "dotenv/config";
import express, { type Request, type Response } from "express";
import cors from "cors";
import { handleChat } from "./agent";

const app = express();
const port = process.env.PORT ? Number(process.env.PORT) : 4000;

app.use(cors());
app.use(express.json());

app.post("/api/chat", async (req: Request, res: Response) => {
  const { sessionId, message } = req.body ?? {};
  if (!sessionId || !message) {
    return res.status(400).json({
      error: "sessionId and message are required",
    });
  }
  try {
    const response = await handleChat(sessionId, message);
    return res.json(response);
  } catch (error) {
    console.error("[/api/chat] Error", error);
    return res.status(500).json({
      error: "Agent failed to respond. Please retry.",
    });
  }
});

app.get("/healthz", (_req, res) => {
  res.json({ status: "ok" });
});

app.listen(port, () => {
  console.log(`PartSelect agent backend listening on http://localhost:${port}`);
});

