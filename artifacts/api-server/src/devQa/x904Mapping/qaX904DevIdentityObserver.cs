// DEV-only SCM service: one metadata read on start; no SDK, socket, polling,
// worker, task, dispatch, booking database, or production access.
using System;
using System.IO;
using System.Security;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using System.Diagnostics;

internal sealed class X904DevIdentityObserver : ServiceBase {
    internal const string Name = "SC-X904-DEV-Identity-Observer";
    private static readonly string Root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), Name);
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 16384 };
    public X904DevIdentityObserver() { ServiceName = Name; CanStop = true; AutoLog = false; }
    private static string Hash(byte[] b) { using (var h = SHA256.Create()) return BitConverter.ToString(h.ComputeHash(b)).Replace("-","").ToLowerInvariant(); }
    private static string ServiceSid() {
        using(var h=SHA1.Create()) {
            var b=h.ComputeHash(Encoding.Unicode.GetBytes(Name.ToUpperInvariant()));
            var s="S-1-5-80"; for(int i=0;i<5;i++) s+="-"+BitConverter.ToUInt32(b,4*i); return s;
        }
    }
    private static bool Hex(object o) { var s=o as string; return s!=null && System.Text.RegularExpressions.Regex.IsMatch(s,"^[a-f0-9]{64}$"); }
    private static void Require(bool t,string code) { if(!t) throw new InvalidOperationException(code); }
    protected override void OnStart(string[] args) {
        var input=Path.Combine(Root,"input","observation.json");
        var output=Path.Combine(Root,"state","status.json");
        Require(WindowsIdentity.GetCurrent().User.Value==ServiceSid(),"SERVICE_TOKEN_MISMATCH");
        Require((File.GetAttributes(input)&FileAttributes.ReparsePoint)==0,"INPUT_REPARSE");
        var b=File.ReadAllBytes(input); Require(b.Length>0 && b.Length<=16384,"INPUT_SIZE");
        var x=Json.Deserialize<Dictionary<string,object>>(Encoding.UTF8.GetString(b));
        Require(x.Count==9 && (string)x["schema"]=="SC_X904_DEV_IDENTITY_METADATA_V1" &&
            (bool)x["actualMachineSerialSigned"]==false && (bool)x["actualPeerEndpointSigned"]==false &&
            (bool)x["sourceSerialGuardVerified"]==true && Hex(x["snapshotDigest"]) && Hex(x["sourceDigest"]) &&
            Hex(x["observerReceiptDigest"]) && x.ContainsKey("capturedAtUtc") && x.ContainsKey("snapshotAgeSeconds"),"INPUT_SCOPE");
        bool denied=false; try { using(var f=File.Open(input,FileMode.Open,FileAccess.Write,FileShare.Read)) {} } catch(UnauthorizedAccessException){denied=true;}
        Require(denied,"INPUT_WRITE_NOT_DENIED");
        var result=new Dictionary<string,object> {
            {"schema","SC_X904_DEV_IDENTITY_STATUS_V1"},{"environment","DEV_ISOLATED"},
            {"status","HOLD_ACTUAL_BINDING"},{"serviceTokenMatched",true},{"inputWriteDenied",true},
            {"inputDigest",Hash(b)},{"processId",Process.GetCurrentProcess().Id},
            {"capturedAtUtc",x["capturedAtUtc"]},{"evaluatedAtUtc",DateTime.UtcNow.ToString("o")},
            {"actualMachineSerialSigned",false},{"actualPeerEndpointSigned",false},
            {"deviceCommands",0},{"deviceConnections",0},{"bookingWrites",0},{"workerActivated",false}
        };
        Require(!File.Exists(output),"STATUS_ALREADY_EXISTS"); // one start/one report, never overwrite.
        var tmp=output+".new"; using(var s=new FileStream(tmp,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
            var data=Encoding.UTF8.GetBytes(Json.Serialize(result)); s.Write(data,0,data.Length); s.Flush(true);
        }
        File.Move(tmp,output);
    }
    protected override void OnStop() {}
    public static void Main() { ServiceBase.Run(new X904DevIdentityObserver()); }
}
