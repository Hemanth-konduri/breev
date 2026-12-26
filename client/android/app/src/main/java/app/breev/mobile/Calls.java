package app.breev.mobile;

import android.app.*;
import android.content.*;
import android.media.*;
import android.os.*;
import androidx.core.app.NotificationCompat;
import androidx.core.app.Person;
import com.capacitorjs.plugins.pushnotifications.MessagingService;
import com.google.firebase.messaging.RemoteMessage;
import com.getcapacitor.*;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.net.*;
import java.util.*;
import org.json.JSONObject;

public class Calls extends MessagingService {
    private static final String CHANNEL = "breev_live_calls";
    private static final Set<String> stopped = Collections.synchronizedSet(new LinkedHashSet<>());
    private static volatile String answered;
    private static volatile long deadline;

    static void dismiss(Context context,String id) {
        synchronized(stopped) {
            if(stopped.size()>128) stopped.clear();
            stopped.add(id);
            context.getSystemService(NotificationManager.class).cancel(id,1);
        }
    }

    static int check(String ticket,boolean decline) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection)new URL("https://wechat-1pkt.onrender.com/api/push/ring").openConnection();
            c.setConnectTimeout(3500);
            c.setReadTimeout(3500);
            c.setInstanceFollowRedirects(false);
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type","application/json");
            try(java.io.OutputStream out=c.getOutputStream()){
                out.write(new JSONObject().put("ticket",ticket).put("decline",decline).toString().getBytes("UTF-8"));
            }
            if(c.getResponseCode()==410) return 0;
            if(c.getResponseCode()!=200) return -1;
            try(Scanner sc=new Scanner(c.getInputStream())){
                return new JSONObject(sc.useDelimiter("\\A").next()).getInt("remaining");
            }
        } catch(Exception e){return -1;}
        finally {if(c!=null)c.disconnect();}
    }

    @Override public void onMessageReceived(RemoteMessage message) {
        Map<String,String> d=message.getData();
        String id=d.get("callId"), type=d.get("type");
        if("breev_test".equals(type)){
            getSystemService(NotificationManager.class).notify(42,new NotificationCompat.Builder(this,"breev_messages")
                .setSmallIcon(android.R.drawable.ic_dialog_info).setContentTitle("Breev test")
                .setContentText("Firebase reached this phone.").setAutoCancel(true).build());
            return;
        }
        if(id==null){super.onMessageReceived(message);return;}
        if("cancel_call".equals(type)){dismiss(this,id);return;}
        if(!"incoming_call".equals(type))return;
        String ticket=d.get("ticket");
        long start=SystemClock.elapsedRealtime();
        int live=check(ticket,false);
        long remaining=live-(SystemClock.elapsedRealtime()-start);
        // A transient network failure may still allow a fresh, short ring.
        if(live<0 && ticket!=null){
            long age=System.currentTimeMillis()-message.getSentTime();
            if(age<0 || age>10000)return;
            remaining=10000-age;
        }
        if(remaining<500)return;
        NotificationManager manager=getSystemService(NotificationManager.class);
        if(Build.VERSION.SDK_INT>=26){
            NotificationChannel channel=new NotificationChannel(CHANNEL,"Live calls",NotificationManager.IMPORTANCE_HIGH);
            channel.enableVibration(true);
            channel.setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                new AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).build());
            manager.createNotificationChannel(channel);
        }
        int flags=PendingIntent.FLAG_IMMUTABLE|PendingIntent.FLAG_UPDATE_CURRENT;
        PendingIntent answer=PendingIntent.getActivity(this,0,new Intent(this,Answer.class).setAction(ticket).putExtra("id",id).putExtra("until",start+remaining),flags);
        PendingIntent decline=PendingIntent.getBroadcast(this,0,new Intent(this,Decline.class).setAction(ticket).putExtra("id",id),flags);
        PendingIntent open=PendingIntent.getActivity(this,0,new Intent(this,MainActivity.class),flags);
        boolean video="video".equals(d.get("mediaType"));
        Person person=new Person.Builder().setName(d.get("callerName")).setImportant(true).build();
        Notification n=new NotificationCompat.Builder(this,CHANNEL)
            .setSmallIcon(android.R.drawable.sym_call_incoming)
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(person,decline,answer).setIsVideo(video))
            .setContentIntent(open).setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX).setOngoing(true)
            .setTimeoutAfter(remaining).setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)).build();
        n.flags |= Notification.FLAG_INSISTENT;
        synchronized(stopped){if(!stopped.contains(id)) manager.notify(id,1,n);}
    }

    public static class Decline extends BroadcastReceiver {
        public void onReceive(Context context,Intent intent){
            dismiss(context,intent.getStringExtra("id"));
            PendingResult result=goAsync();
            new Thread(()->{try{check(intent.getAction(),true);}finally{result.finish();}}).start();
        }
    }

    public static class Answer extends Activity {
        protected void onCreate(Bundle state){
            super.onCreate(state);
            String id=getIntent().getStringExtra("id");
            deadline=getIntent().getLongExtra("until",0);
            if(!stopped.contains(id) && deadline>SystemClock.elapsedRealtime()){
                answered=id;
                dismiss(this,id);
                startActivity(new Intent(this,MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP));
            }
            finish();
        }
    }

    @CapacitorPlugin(name="CallActions")
    public static class Actions extends Plugin {
        @PluginMethod public void consume(PluginCall call){
            JSObject data=new JSObject();
            String id=call.getString("id");
            if(id!=null && id.equals(answered) && SystemClock.elapsedRealtime()<deadline){
                answered=null;
                data.put("answer",true);
            }
            call.resolve(data);
        }
    }
}
