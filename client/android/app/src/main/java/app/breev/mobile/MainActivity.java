package app.breev.mobile;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override public void onCreate(android.os.Bundle state) {
        registerPlugin(Calls.Actions.class);
        super.onCreate(state);
    }
}
