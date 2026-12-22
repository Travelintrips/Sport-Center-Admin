import express from "express";
import router from "./routes/corporateGymDrafts";

export default function createCorporateOpsApp() {
  const app=express();
  app.disable("x-powered-by");
  app.use(express.json({limit:"32kb"}));
  app.use((req,_res,next)=>{
    // Do not log request bodies, employee identifiers, tokens or DB errors.
    Object.assign(req,{log:{error:()=>console.error("CORPORATE_OPS_REQUEST_FAILED")}});
    next();
  });
  app.get(["/health","/healthz","/readiness","/api/health","/api/healthz","/api/readiness"],(_req,res)=>res.json({ok:true,mode:"corporate_ops",deviceWrites:false}));
  app.use("/api",router);
  return app;
}
