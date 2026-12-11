# Preserve source file & line numbers for Play Console R8 deobfuscation (mapping.txt)
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod

# Preserve all JNI native method entry points across bundled native libraries
-keepclasseswithmembernames,includedescriptorclasses class * {
    native <methods>;
}

# MapLibre Native SDK (JNI C++ <-> Java/Kotlin callbacks, style sources, geometry, and Gson models)
-keep class org.maplibre.** { *; }
-dontwarn org.maplibre.**

# AndroidX Bundled SQLite JNI driver (read-only FTS5 + R-Tree offline search)
-keep class androidx.sqlite.** { *; }

# Kotlinx Serialization support (safe when present or absent on classpath)
-dontwarn kotlinx.serialization.**
-keepattributes RuntimeVisibleAnnotations,AnnotationDefault
-if class * { @kotlinx.serialization.Serializable *; }
-keepclassmembers class <1> {
    static <1>$Companion Companion;
}
-if class * { @kotlinx.serialization.Serializable *; }
-keep class <1>$$serializer { *; }
