package com.baaichat.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Private browser-based preview. No credentials, media, or untrusted launch URLs are handled here. */
public final class PreviewActivity extends Activity {
    private static final Uri HOME = Uri.parse("https://www.baaichat.com/feed");
    private TextView status;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.setGravity(Gravity.CENTER);
        layout.setPadding(32, 48, 32, 48);
        layout.setBackgroundColor(Color.rgb(20, 20, 20));

        TextView brand = new TextView(this);
        brand.setText("baaiChat.");
        brand.setTextColor(0xffe9c667);
        brand.setTextSize(36);
        brand.setGravity(Gravity.CENTER);
        layout.addView(brand);

        status = new TextView(this);
        status.setText("Android preview");
        status.setTextColor(0xffe9e5da);
        status.setGravity(Gravity.CENTER);
        status.setPadding(0, 16, 0, 32);
        layout.addView(status);

        Button open = new Button(this);
        open.setText("Open BaaiChat");
        open.setOnClickListener(new android.view.View.OnClickListener() { @Override public void onClick(android.view.View v) { openSite(); } });
        layout.addView(open);
        setContentView(layout);
        if (saved == null) openSite();
    }

    private void openSite() {
        Intent intent = new Intent(Intent.ACTION_VIEW, HOME);
        intent.addCategory(Intent.CATEGORY_BROWSABLE);
        // Android Custom Tabs protocol. Browsers without support can open the same HTTPS URL normally.
        Bundle extras = new Bundle();
        extras.putBinder("android.support.customtabs.extra.SESSION", null);
        extras.putInt("android.support.customtabs.extra.TOOLBAR_COLOR", 0xff141414);
        extras.putBoolean("android.support.customtabs.extra.EXTRA_ENABLE_INSTANT_APPS", false);
        intent.putExtras(extras);
        try {
            startActivity(intent);
            status.setText("Android preview");
        } catch (ActivityNotFoundException e) {
            status.setText("Install or enable an up-to-date web browser, then try again.");
        }
    }
}
