// Candidate: passive local OS metadata only; no device/network connection or command.
// No signer installed. A capture is an unsigned witness, never a physical binding PASS.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

public static class X904ComMetadataCapture {
    const int AF_INET=2, TCP_TABLE_OWNER_MODULE_ALL=8;
    const uint ERROR_INSUFFICIENT_BUFFER=122;
    const int MaxBytes=4*1024*1024, Established=5;
    [StructLayout(LayoutKind.Sequential)]
    public struct Row {
        public uint State, LocalAddr, LocalPort, RemoteAddr, RemotePort, Owner;
        public long Created;
        [MarshalAs(UnmanagedType.ByValArray,SizeConst=16)] public ulong[] Module;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct TableAlignment { public uint Count; public Row First; }
    [DllImport("iphlpapi.dll",SetLastError=false)]
    static extern uint GetExtendedTcpTable(IntPtr table,ref int size,bool sort,int family,int tableClass,uint reserved);
    public sealed class Snapshot {
        public int Pid;
        public long StartFileTime, CapturedFileTime;
        public Row[] Rows;
    }
    public sealed class Evidence {
        public string SessionId, SourceDigest, SerialDigest, EndpointDigest, SocketDigest;
        public int Pid;
        public long ProcessStartFileTime, BeforeFileTime, AfterFileTime, SocketCreatedFileTime;
        public string ProofClass="UNSIGNED_SDK_READBACK_WITH_OS_TCP_WITNESS";
        public string ActualBinding="HOLD_ACTUAL_BINDING";
        public bool ActualMachineSerialSigned=false, ActualPeerEndpointSigned=false;
        public int DeviceConnectionsInitiated=0, DeviceCommandsIssued=0;
    }
    static string Hash(string value) {
        using(var sha=SHA256.Create()) {
            return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(value))).Replace("-","").ToLowerInvariant();
        }
    }
    static bool Hex(string s){return s!=null && System.Text.RegularExpressions.Regex.IsMatch(s,"^[a-f0-9]{64}$");}
    static int Port(uint p){return ((int)p&255)*256+(((int)p>>8)&255);}
    static IPAddress Address(uint a){return new IPAddress(BitConverter.GetBytes(a));}
    static string Endpoint(Row r){return Address(r.RemoteAddr).ToString()+":"+Port(r.RemotePort).ToString(CultureInfo.InvariantCulture);}
    static string Tuple(Row r){return Address(r.LocalAddr).ToString()+":"+Port(r.LocalPort).ToString(CultureInfo.InvariantCulture)+"|"+Endpoint(r)+"|"+r.Owner.ToString(CultureInfo.InvariantCulture)+"|"+r.Created.ToString(CultureInfo.InvariantCulture);}
    public static Snapshot ReadCurrentProcess() {
        if(!Environment.Is64BitProcess) throw new InvalidOperationException("X64_REQUIRED");
        int size=0;
        uint result=GetExtendedTcpTable(IntPtr.Zero,ref size,false,AF_INET,TCP_TABLE_OWNER_MODULE_ALL,0);
        if(result!=ERROR_INSUFFICIENT_BUFFER||size<8||size>MaxBytes)throw new InvalidOperationException("TCP_TABLE_SIZE");
        IntPtr ptr=Marshal.AllocHGlobal(size);
        try {
            int allocated=size;
            if(GetExtendedTcpTable(ptr,ref size,false,AF_INET,TCP_TABLE_OWNER_MODULE_ALL,0)!=0||size>allocated)throw new InvalidOperationException("TCP_TABLE_READ");
            int count=Marshal.ReadInt32(ptr);
            int offset=(int)Marshal.OffsetOf(typeof(TableAlignment),"First"), stride=Marshal.SizeOf(typeof(Row));
            if(count<0||offset+(long)count*stride>size)throw new InvalidOperationException("TCP_TABLE_BOUNDS");
            using(var process=Process.GetCurrentProcess()){
                var rows=new List<Row>();
                for(int i=0;i<count;i++){
                    var row=(Row)Marshal.PtrToStructure(IntPtr.Add(ptr,offset+i*stride),typeof(Row));
                    if(row.Owner==(uint)process.Id&&row.State==Established)rows.Add(row);
                }
                return new Snapshot{Pid=process.Id,StartFileTime=process.StartTime.ToUniversalTime().ToFileTimeUtc(),CapturedFileTime=DateTime.UtcNow.ToFileTimeUtc(),Rows=rows.ToArray()};
            }
        } finally {Marshal.FreeHGlobal(ptr);}
    }
    // Pure correlation; no original source, snapshot, socket, or SDK access.
    public static Evidence Correlate(Snapshot before,Snapshot after,string serial,string expectedSerial,string expectedIp,int expectedPort,string sourceDigest,string sessionId) {
        Guid id;
        IPAddress ip;
        if(before==null||after==null||before.Rows==null||after.Rows==null||!Hex(sourceDigest)||!Guid.TryParseExact(sessionId,"D",out id)||id==Guid.Empty)throw new InvalidOperationException("SCOPE");
        if(String.IsNullOrEmpty(serial)||serial!=expectedSerial||!IPAddress.TryParse(expectedIp,out ip)||ip.AddressFamily!=System.Net.Sockets.AddressFamily.InterNetwork||expectedPort<1||expectedPort>65535)throw new InvalidOperationException("SERIAL_OR_TARGET");
        if(before.Pid<=0||before.Pid!=after.Pid||before.StartFileTime!=after.StartFileTime||before.StartFileTime<=0||before.StartFileTime>before.CapturedFileTime||before.CapturedFileTime>after.CapturedFileTime||after.CapturedFileTime-before.CapturedFileTime>TimeSpan.FromSeconds(30).Ticks)throw new InvalidOperationException("PROCESS_OR_WINDOW");
        if(before.Rows.Length!=0||after.Rows.Length!=1)throw new InvalidOperationException("AMBIGUOUS_OR_PREEXISTING_SOCKET");
        var r=after.Rows[0];
        if(r.Owner!=(uint)after.Pid||r.State!=Established||r.Created<before.CapturedFileTime||r.Created>after.CapturedFileTime||Port(r.LocalPort)==0||Port(r.RemotePort)!=expectedPort||!Address(r.RemoteAddr).Equals(ip))throw new InvalidOperationException("NATIVE_PEER_MISMATCH");
        return new Evidence{SessionId=sessionId,SourceDigest=sourceDigest,SerialDigest=Hash("X904-SERIAL-V1|"+serial),EndpointDigest=Hash("X904-PEER-V1|"+Endpoint(r)),SocketDigest=Hash("X904-TUPLE-V1|"+Tuple(r)),Pid=after.Pid,ProcessStartFileTime=after.StartFileTime,BeforeFileTime=before.CapturedFileTime,AfterFileTime=after.CapturedFileTime,SocketCreatedFileTime=r.Created};
    }
}
