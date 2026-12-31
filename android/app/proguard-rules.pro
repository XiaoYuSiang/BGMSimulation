# Keep JavascriptInterface methods for WebView bridge
-keepclassmembers class com.xiaoyusiang.bgmsimulation.WebAppBridge {
    @android.webkit.JavascriptInterface <methods>;
}
