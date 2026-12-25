import { Router, Request, Response } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { deletePushToken, savePushToken } from "../services/fcm";

const pushRouter = Router();
pushRouter.use(requireAuth);

const tokenSchema = z.object({
  token: z.string().trim().min(10).max(4096),
  platform: z.enum(["android", "ios", "web"]).default("android"),
});

pushRouter.post("/token", async (req: Request, res: Response) => {
  const parsed = tokenSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid push token" });
    return;
  }
  try {
    await savePushToken(req.auth!.userId, parsed.data.token, parsed.data.platform);
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Save push token error:", err);
    res.status(500).json({ error: "Unable to save push token" });
  }
});

pushRouter.delete("/token", async (req: Request, res: Response) => {
  const parsed = z.object({ token: z.string().trim().min(10).max(4096) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid push token" });
    return;
  }
  try {
    await deletePushToken(req.auth!.userId, parsed.data.token);
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Delete push token error:", err);
    res.status(500).json({ error: "Unable to delete push token" });
  }
});

export default pushRouter;
