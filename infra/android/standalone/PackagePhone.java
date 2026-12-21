import java.io.*;
import java.nio.file.*;
import java.security.*;
import java.security.cert.X509Certificate;
import java.util.*;
import java.util.zip.*;
import com.android.apksig.*;

class PackagePhone {
    static final Set<String> entries = new HashSet<>();
    static void add(ZipOutputStream out, String name, byte[] content) throws IOException {
        if (!entries.add(name)) return;
        ZipEntry e = new ZipEntry(name);
        if (name.equals("resources.arsc")) {
            CRC32 crc = new CRC32();
            crc.update(content);
            e.setCrc(crc.getValue());
            e.setMethod(ZipEntry.STORED);
            e.setSize(content.length);
            e.setCompressedSize(content.length);
            // First ZIP record. Align the resource table on a four-byte boundary.
            int padding = (4 - ((30 + name.length()) % 4)) % 4;
            if (padding != 0) e.setExtra(Arrays.copyOf(new byte[]{0,0,(byte)padding,0,0,0,0},4+padding));
        }
        out.putNextEntry(e);
        out.write(content);
        out.closeEntry();
    }
    static void merge(ZipOutputStream out, String file, boolean assetsOnly) throws IOException {
        try (ZipFile zip = new ZipFile(file)) {
            if (file.equals("resources.apk")) add(out,"resources.arsc",zip.getInputStream(zip.getEntry("resources.arsc")).readAllBytes());
            for (var e : Collections.list(zip.entries())) {
                String name = e.getName();
                if (e.isDirectory() || name.endsWith(".class")) continue;
                if (assetsOnly && !name.startsWith("META-INF/services/") && !name.endsWith(".gz") && !name.endsWith(".properties") && !name.endsWith(".bin")) continue;
                add(out,name,zip.getInputStream(e).readAllBytes());
            }
        }
    }
    public static void main(String[] args) throws Exception {
        try (var out = new ZipOutputStream(new FileOutputStream("unsigned.apk"))) {
            merge(out,"resources.apk",false);
            merge(out,"dex.zip",false);
            boolean jars=false;
            for(int i=1;i<args.length;i++) {
                if (args[i].equals("--")) { jars=true; continue; }
                if (jars) merge(out,args[i],true);
                else {
                    var path=Path.of(args[i]);
                    add(out,"lib/arm64-v8a/"+path.getFileName(),Files.readAllBytes(path));
                }
            }
        }
        for (String name:List.of("classes.dex","lib/arm64-v8a/liblkjingle_peerconnection_so.so","lib/arm64-v8a/liblivekit_ffi.so","lib/arm64-v8a/libjnidispatch.so","META-INF/services/kotlinx.coroutines.internal.MainDispatcherFactory"))
            if(!entries.contains(name)) throw new IOException("Missing "+name);
        var password="android".toCharArray();
        var store=KeyStore.getInstance(new File(args[0]),password);
        var signer=new ApkSigner.SignerConfig.Builder("fleet",(PrivateKey)store.getKey("fleet",password),
          List.of((X509Certificate)store.getCertificate("fleet"))).build();
        var apk=new File("signed.apk");
        new ApkSigner.Builder(List.of(signer)).setInputApk(new File("unsigned.apk")).setOutputApk(apk)
          .setMinSdkVersion(24).setV1SigningEnabled(false).setV2SigningEnabled(true).setV3SigningEnabled(true).build().sign();
        var verified=new ApkVerifier.Builder(apk).build().verify();
        var v2=new ApkVerifier.Builder(apk).setMinCheckedPlatformVersion(24).setMaxCheckedPlatformVersion(27).build().verify();
        if(!verified.isVerified() || !verified.isVerifiedUsingV3Scheme() || !v2.isVerifiedUsingV2Scheme())
            throw new IOException("Signature verification failed "+verified.getErrors()+" "+v2.getErrors());
        System.out.println("APK verified with v2 and v3 signatures");
    }
}
