import { createRateLimiter } from "../middleware/rateLimit";
import { testAndroid } from "../services/fcm";
import { checkRing } from "../services/ringing";
import { Router, Request, Response } from "express";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { deletePushToken, savePushToken } from "../services/fcm";

const pushRouter = Router();
// A random single-recipient capability is available before the WebView logs in.
pushRouter.post("/ring", (req,res)=>{
  const remaining = checkRing(req.body?.ticket,req.body?.decline===true);
  res.set("Cache-Control","no-store").status(remaining ? 200 : 410).json({remaining});
});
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

pushRouter.post("/test",createRateLimiter({windowMs:60000,maxRequests:5,keyPrefix:"push-test"}),async(req,res)=>{
  const input=tokenSchema.safeParse(req.body);
  if(!input.success){res.sendStatus(400);return;}
  try {res.json({result:await testAndroid(req.auth!.userId,input.data.token)});}
  catch {res.status(503).json({error:"Firebase could not be reached."});}
});

export default pushRouter;
