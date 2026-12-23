using System;
using System.Net;
public static class X904ComMetadataCaptureTest {
 static int n;
 static void Check(bool v){if(!v)throw new Exception("ASSERT");n++;}
 static void Reject(Action a,string expected){try{a();throw new Exception("NOT_REJECTED");}catch(InvalidOperationException e){Check(e.Message==expected);}}
 static uint Ip(string s){return BitConverter.ToUInt32(IPAddress.Parse(s).GetAddressBytes(),0);}
 static uint Port(int p){return (uint)(((p&255)<<8)|((p>>8)&255));}
 static X904ComMetadataCapture.Snapshot B(){return new X904ComMetadataCapture.Snapshot{Pid=123,StartFileTime=100, CapturedFileTime=200,Rows=new X904ComMetadataCapture.Row[0]};}
 static X904ComMetadataCapture.Snapshot A(){return new X904ComMetadataCapture.Snapshot{Pid=123,StartFileTime=100,CapturedFileTime=300,Rows=new[]{new X904ComMetadataCapture.Row{Owner=123,State=5,Created=250,LocalAddr=Ip("127.0.0.1"),LocalPort=Port(1234),RemoteAddr=Ip("127.0.0.2"),RemotePort=Port(4370)}}};}
 static X904ComMetadataCapture.Evidence C(X904ComMetadataCapture.Snapshot b,X904ComMetadataCapture.Snapshot a,string serial="QA",string hash=null){return X904ComMetadataCapture.Correlate(b,a,serial,"QA","127.0.0.2",4370,hash??new string('a',64),Guid.NewGuid().ToString("D"));}
 public static void Main(){
  var e=C(B(),A());Check(e.ActualBinding=="HOLD_ACTUAL_BINDING");Check(!e.ActualMachineSerialSigned&&!e.ActualPeerEndpointSigned);Check(e.SerialDigest.Length==64&&e.EndpointDigest.Length==64&&e.SocketDigest.Length==64);Check(e.DeviceConnectionsInitiated==0&&e.DeviceCommandsIssued==0);
  Reject(()=>C(B(),A(),"wrong"),"SERIAL_OR_TARGET");Reject(()=>C(B(),A(),"QA","bad"),"SCOPE");
  var b=B();b.Rows=A().Rows;Reject(()=>C(b,A()),"AMBIGUOUS_OR_PREEXISTING_SOCKET");
  var a=A();a.Rows=new X904ComMetadataCapture.Row[0];Reject(()=>C(B(),a),"AMBIGUOUS_OR_PREEXISTING_SOCKET");
  a=A();a.Rows=new[]{a.Rows[0],a.Rows[0]};Reject(()=>C(B(),a),"AMBIGUOUS_OR_PREEXISTING_SOCKET");
  a=A();a.Pid++;Reject(()=>C(B(),a),"PROCESS_OR_WINDOW");
  a=A();a.StartFileTime++;Reject(()=>C(B(),a),"PROCESS_OR_WINDOW");
  a=A();a.CapturedFileTime=200+TimeSpan.FromSeconds(31).Ticks;Reject(()=>C(B(),a),"PROCESS_OR_WINDOW");
  a=A();a.Rows[0].Created=199;Reject(()=>C(B(),a),"NATIVE_PEER_MISMATCH");
  a=A();a.Rows[0].Created=301;Reject(()=>C(B(),a),"NATIVE_PEER_MISMATCH");
  a=A();a.Rows[0].Owner=456;Reject(()=>C(B(),a),"NATIVE_PEER_MISMATCH");
  a=A();a.Rows[0].RemoteAddr=Ip("127.0.0.3");Reject(()=>C(B(),a),"NATIVE_PEER_MISMATCH");
  a=A();a.Rows[0].RemotePort=Port(80);Reject(()=>C(B(),a),"NATIVE_PEER_MISMATCH");
  a=A();a.Rows[0].State=8;Reject(()=>C(B(),a),"NATIVE_PEER_MISMATCH");
  a=A();a.Rows[0].LocalPort=0;Reject(()=>C(B(),a),"NATIVE_PEER_MISMATCH");
  Console.WriteLine("COM_NATIVE_CORRELATION_FIXTURE_PASS="+n);
 }
}
